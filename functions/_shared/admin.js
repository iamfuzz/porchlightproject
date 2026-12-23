// Endpoints for admins and reviewers. Everything except login requires a valid session.
// Admins are listed in ADMIN_EMAILS; reviewers are added by an admin and can only grade.
import {
  HttpError, json, getSettings, setSetting, randomHex, sha256, hashPassword, safeEqual,
} from './core.js';

const SESSION_HOURS = 8;
const LOCK_MINUTES = 15;
const MAX_TRIES = 5;
const MIN_PASSWORD = 10;

const cookie = (value, maxAge) =>
  `plp_session=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

const readToken = (request) =>
  (request.headers.get('Cookie') || '').match(/(?:^|;\s*)plp_session=([a-f0-9]{64})/)?.[1];

const allowedEmails = (env) =>
  (env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

async function roleOf(env, email) {
  if (allowedEmails(env).includes(email)) return 'admin';
  const reviewer = await env.DB.prepare('SELECT 1 FROM reviewers WHERE email = ?').bind(email).first();
  return reviewer ? 'reviewer' : null;
}

// The admins table holds passwords for both roles. An admin's row is created on first login,
// from the starting password set in Cloudflare; a reviewer's is created when they are added.
async function findAccount(env, email) {
  const role = await roleOf(env, email);
  if (!role) return null;
  const select = () => env.DB.prepare('SELECT * FROM admins WHERE email = ?').bind(email).first();
  const existing = await select();
  if (role === 'reviewer') return existing;
  if (existing || !env.ADMIN_INITIAL_PASSWORD) return existing;
  const salt = randomHex(16);
  await env.DB.prepare('INSERT OR IGNORE INTO admins (email, salt, hash) VALUES (?, ?, ?)')
    .bind(email, salt, await hashPassword(env, env.ADMIN_INITIAL_PASSWORD, salt))
    .run();
  return select();
}

async function startSession(env, email) {
  const token = randomHex(32);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, email, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256(token), email, Date.now() + SESSION_HOURS * 3600e3),
  ]);
  return cookie(token, SESSION_HOURS * 3600);
}

export async function login(request, env) {
  const body = await request.json().catch(() => ({}));
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '').slice(0, 200);
  const wrong = new HttpError(401, 'Wrong email or password.');

  const admin = await findAccount(env, email);
  if (!admin) throw wrong;
  if (admin.locked_until > Date.now()) {
    throw new HttpError(429, `Too many wrong tries. Wait ${LOCK_MINUTES} minutes.`);
  }

  if (!safeEqual(await hashPassword(env, password, admin.salt), admin.hash)) {
    await env.DB.prepare(
      `UPDATE admins SET
         locked_until = CASE WHEN failures + 1 >= ?1 THEN ?2 ELSE locked_until END,
         failures = CASE WHEN failures + 1 >= ?1 THEN 0 ELSE failures + 1 END
       WHERE email = ?3`,
    ).bind(MAX_TRIES, Date.now() + LOCK_MINUTES * 60e3, email).run();
    throw wrong;
  }

  await env.DB.prepare('UPDATE admins SET failures = 0, locked_until = 0 WHERE email = ?').bind(email).run();
  return json({ mustChange: !!admin.must_change }, 200, { 'Set-Cookie': await startSession(env, email) });
}

async function currentUser(request, env) {
  const token = readToken(request);
  const row = token && await env.DB.prepare(
    `SELECT a.* FROM sessions s JOIN admins a ON a.email = s.email
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(await sha256(token), Date.now()).first();
  const role = row && await roleOf(env, row.email);
  if (!role) throw new HttpError(401, 'Please log in.');
  return { ...row, role };
}

async function changePassword(request, env, admin) {
  const { current = '', next = '' } = await request.json();
  if (!safeEqual(await hashPassword(env, String(current), admin.salt), admin.hash)) {
    throw new HttpError(400, 'Your current password is wrong.');
  }
  if (String(next).length < MIN_PASSWORD || next.length > 200) {
    throw new HttpError(400, `Use a new password of at least ${MIN_PASSWORD} characters.`);
  }
  if (next === current || next === env.ADMIN_INITIAL_PASSWORD) {
    throw new HttpError(400, 'Choose a password different from the old one.');
  }
  const salt = randomHex(16);
  await env.DB.batch([
    env.DB.prepare('UPDATE admins SET salt = ?, hash = ?, must_change = 0 WHERE email = ?')
      .bind(salt, await hashPassword(env, next, salt), admin.email),
    env.DB.prepare('DELETE FROM sessions WHERE email = ?').bind(admin.email),
  ]);
  return json({ ok: true }, 200, { 'Set-Cookie': await startSession(env, admin.email) });
}

// Submissions with scores. Names and emails are included only where `showName` allows.
async function listSubmissions(env, grader, showName) {
  const [subs, scores] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM submissions ORDER BY created_at'),
    env.DB.prepare('SELECT * FROM scores'),
  ]);
  return subs.results.map((s) => {
    const mine = scores.results.filter((x) => x.submission_id === s.id);
    const own = mine.find((x) => x.grader === grader);
    return {
      id: s.id,
      status: s.status,
      text: s.essay_text,
      fileType: s.file_type,
      created: new Date(s.created_at).toISOString(),
      myPoints: own ? JSON.parse(own.points) : null,
      graders: mine.length,
      average: mine.length ? mine.reduce((sum, x) => sum + x.total, 0) / mine.length : null,
      ...(showName(s) ? { name: s.name, email: s.email } : {}),
    };
  }).sort((a, b) => (b.average ?? -1) - (a.average ?? -1));
}

// Adds a reviewer, or gives an existing one a new temporary password.
async function addReviewer(request, env) {
  const body = await request.json();
  const email = String(body.email || '').trim().toLowerCase();
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.');
  }
  if (allowedEmails(env).includes(email)) throw new HttpError(400, 'That address is already an admin.');
  const password = randomHex(6);
  const salt = randomHex(16);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO reviewers (email) VALUES (?)').bind(email),
    env.DB.prepare(
      `INSERT INTO admins (email, salt, hash) VALUES (?1, ?2, ?3)
       ON CONFLICT(email) DO UPDATE SET salt = ?2, hash = ?3, must_change = 1, failures = 0, locked_until = 0`,
    ).bind(email, salt, await hashPassword(env, password, salt)),
    env.DB.prepare('DELETE FROM sessions WHERE email = ?').bind(email),
  ]);
  return json({ email, password });
}

// Scores already given stay in the averages.
async function removeReviewer(request, env) {
  const email = String((await request.json()).email || '');
  if (allowedEmails(env).includes(email)) throw new HttpError(400, 'Admins cannot be removed here.');
  await env.DB.batch(['reviewers', 'admins', 'sessions']
    .map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE email = ?`).bind(email)));
  return json({ ok: true });
}

async function score(request, env, admin, id) {
  const { points } = await request.json();
  const count = (await getSettings(env)).criteria.length || 1;
  if (!Array.isArray(points) || points.length !== count
    || points.some((p) => typeof p !== 'number' || !(p >= 0 && p <= 10))) {
    throw new HttpError(400, 'Give every item a score from 0 to 10.');
  }
  if (!await env.DB.prepare('SELECT 1 FROM submissions WHERE id = ?').bind(id).first()) {
    throw new HttpError(404, 'Not found.');
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO scores (submission_id, grader, points, total) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(submission_id, grader) DO UPDATE SET points = ?3, total = ?4`,
    ).bind(id, admin.email, JSON.stringify(points), points.reduce((a, b) => a + b, 0)),
    env.DB.prepare("UPDATE submissions SET status = 'scored' WHERE id = ? AND status = 'received'").bind(id),
  ]);
  return json({ ok: true });
}

async function setStatus(request, env, id) {
  const { status } = await request.json();
  if (!['received', 'scored', 'finalist', 'winner'].includes(status)) throw new HttpError(400, 'Unknown status.');
  // The winner limit is part of the UPDATE so two admins cannot both take the last place.
  const result = await env.DB.prepare(
    `UPDATE submissions SET status = ?1 WHERE id = ?2
       AND (?1 <> 'winner' OR (SELECT COUNT(*) FROM submissions WHERE status = 'winner' AND id <> ?2) < 2)`,
  ).bind(status, id).run();
  if (!result.meta.changes) throw new HttpError(400, 'There can be at most two winners.');
  return json({ ok: true });
}

async function saveSettings(request, env) {
  const { deadline = '', minWords = 0, wordLimit = 0, criteria = [] } = await request.json();
  if (deadline && !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) throw new HttpError(400, 'Enter the deadline as a date.');
  if (!Number.isInteger(wordLimit) || wordLimit < 0 || wordLimit > 10000) {
    throw new HttpError(400, 'Word limit must be a whole number.');
  }
  if (!Number.isInteger(minWords) || minWords < 0 || minWords > 10000 || (wordLimit && minWords > wordLimit)) {
    throw new HttpError(400, 'The minimum must be a whole number no higher than the word limit.');
  }
  if (!Array.isArray(criteria) || criteria.length > 10) throw new HttpError(400, 'Use up to 10 criteria.');
  const clean = criteria.map((c) => String(c).trim().slice(0, 200)).filter(Boolean);
  const before = await getSettings(env);
  if (JSON.stringify(clean) !== JSON.stringify(before.criteria)
    && await env.DB.prepare('SELECT 1 FROM scores').first()) {
    throw new HttpError(400, 'Criteria cannot change after scoring has started.');
  }
  await setSetting(env, 'deadline', deadline);
  await setSetting(env, 'minWords', String(minWords));
  await setSetting(env, 'wordLimit', String(wordLimit));
  await setSetting(env, 'criteria', JSON.stringify(clean));
  return json({ ok: true });
}

async function file(env, id) {
  const row = await env.DB.prepare('SELECT file_type FROM submissions WHERE id = ?').bind(id).first();
  const data = row?.file_type && await env.FILES.get(id, 'arrayBuffer');
  if (!data) throw new HttpError(404, 'File not found. A new upload can take a minute to appear.');
  const pdf = row.file_type === 'application/pdf';
  return new Response(data, {
    headers: {
      'Content-Type': row.file_type,
      'Content-Disposition': `${pdf ? 'inline' : 'attachment'}; filename="essay-${id}.${pdf ? 'pdf' : 'docx'}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}

async function exportCsv(env, admin) {
  const { revealed } = await getSettings(env);
  const rows = await listSubmissions(env, admin.email, () => revealed);
  // A leading quote stops spreadsheet programs from running applicant text as a formula.
  const cell = (v) => {
    const s = String(v ?? '');
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`;
  };
  const columns = ['id', 'status', 'average', 'graders', 'created', 'name', 'email', 'text'];
  const csv = [columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(cell).join(',')).join('\r\n');
  return new Response(`\ufeff${csv}`, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="scholarship-essays.csv"',
      'Cache-Control': 'no-store',
    },
  });
}

async function deleteAll(request, env) {
  const { confirm } = await request.json();
  if (confirm !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
  const { results } = await env.DB.prepare('SELECT id FROM submissions WHERE file_type IS NOT NULL').all();
  for (const { id } of results) await env.FILES.delete(id);
  await env.DB.batch([env.DB.prepare('DELETE FROM scores'), env.DB.prepare('DELETE FROM submissions')]);
  await setSetting(env, 'revealed', '0');
  return json({ ok: true });
}

export async function admin(request, env, parts) {
  const [action, id] = parts;
  const route = `${request.method} ${action}`;
  if (route === 'POST login') return login(request, env);

  const me = await currentUser(request, env);
  if (route === 'POST password') return changePassword(request, env, me);
  if (route === 'POST logout') {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(readToken(request))).run();
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
  }
  // Nothing about any essay is reachable until the starting password has been replaced.
  if (me.must_change) throw new HttpError(403, 'Change your password first.');

  const isAdmin = me.role === 'admin';
  if (route === 'GET data') {
    const settings = await getSettings(env);
    const showName = (s) => isAdmin && settings.revealed && s.status === 'winner';
    let submissions = await listSubmissions(env, me.email, showName);
    if (!isAdmin) {
      // Reviewers see no one else's scores, and no ranking or status that would hint at them.
      submissions = submissions
        .sort((a, b) => a.created.localeCompare(b.created))
        .map(({ id: number, text, fileType, myPoints }) => ({ id: number, text, fileType, myPoints }));
      return json({ email: me.email, role: me.role, settings: { criteria: settings.criteria }, submissions });
    }
    const { results } = await env.DB.prepare('SELECT email FROM reviewers ORDER BY email').all();
    return json({ email: me.email, role: me.role, settings, submissions, reviewers: results.map((r) => r.email) });
  }
  if (route === 'GET file') return file(env, id);
  if (route === 'POST score') return score(request, env, me, id);

  // Everything below is for admins only.
  if (!isAdmin) throw new HttpError(403, 'Only an admin can do that.');
  if (route === 'POST reviewer') return addReviewer(request, env);
  if (route === 'POST reviewer-remove') return removeReviewer(request, env);
  if (route === 'GET export') return exportCsv(env, me);
  if (route === 'POST status') return setStatus(request, env, id);
  if (route === 'POST settings') return saveSettings(request, env);
  if (route === 'POST reveal') {
    if (!await env.DB.prepare("SELECT 1 FROM submissions WHERE status = 'winner'").first()) {
      throw new HttpError(400, 'Mark at least one winner first.');
    }
    await setSetting(env, 'revealed', '1');
    return json({ ok: true });
  }
  if (route === 'POST delete-all') return deleteAll(request, env);
  throw new HttpError(404, 'Not found.');
}
