// Endpoints anyone can call: site configuration and essay submission.
import { HttpError, json, getSettings, isOpen, randomHex } from './core.js';

const MAX_FILE = 5 * 1024 * 1024;
const MAX_TEXT = 60000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function config(env) {
  const s = await getSettings(env);
  return json({
    open: isOpen(s.deadline),
    deadline: s.deadline,
    minWords: s.minWords,
    wordLimit: s.wordLimit,
    criteria: s.criteria,
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
  });
}

async function checkTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) throw new HttpError(503, 'Site setup is incomplete (TURNSTILE_SECRET is missing).');
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET);
  body.append('response', token);
  if (ip) body.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
  if (!(await res.json()).success) throw new HttpError(400, 'The spam check failed. Please try again.');
}

// Looks for an ASCII string in a file without decoding the whole thing.
function contains(bytes, text) {
  const first = text.charCodeAt(0);
  for (let i = bytes.indexOf(first); i !== -1; i = bytes.indexOf(first, i + 1)) {
    let j = 1;
    while (j < text.length && bytes[i + j] === text.charCodeAt(j)) j++;
    if (j === text.length) return true;
  }
  return false;
}

// Decides the type from the file's contents; the name and browser-reported type are ignored.
export function detectType(bytes) {
  const starts = (sig) => [...sig].every((c, i) => bytes[i] === c.charCodeAt(0));
  if (starts('%PDF-')) return 'application/pdf';
  if (starts('PK\x03\x04') && contains(bytes, 'word/document.xml') && !contains(bytes, 'vbaProject')) return DOCX;
  return null;
}

export async function submit(request, env) {
  const settings = await getSettings(env);
  if (!isOpen(settings.deadline)) throw new HttpError(403, 'Submissions are not open right now.');
  if (Number(request.headers.get('Content-Length')) > MAX_FILE + 512 * 1024) {
    throw new HttpError(413, 'That file is larger than 5 MB.');
  }

  const form = await request.formData();
  const field = (name) => String(form.get(name) || '').trim();
  await checkTurnstile(env, field('cf-turnstile-response'), request.headers.get('CF-Connecting-IP'));

  const name = field('name');
  const email = field('email').toLowerCase();
  if (!name || name.length > 100) throw new HttpError(400, 'Please enter your full name.');
  if (email.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.');
  }
  if (field('eligible') !== 'yes') {
    throw new HttpError(400, 'Only members of the Hayesville High School Class of 2027 are eligible.');
  }
  if (field('consent') !== 'yes') throw new HttpError(400, 'Please confirm the rules and parent/guardian consent.');

  const text = field('essay');
  const upload = form.get('file');
  const hasFile = upload && typeof upload !== 'string' && upload.size > 0;
  if (!text === !hasFile) throw new HttpError(400, 'Upload a document or paste your essay (one, not both).');

  let bytes = null;
  let fileType = null;
  if (hasFile) {
    if (upload.size > MAX_FILE) throw new HttpError(413, 'That file is larger than 5 MB.');
    bytes = new Uint8Array(await upload.arrayBuffer());
    fileType = detectType(bytes);
    if (!fileType) throw new HttpError(400, 'Only PDF or Word (.docx) files without macros are accepted.');
  } else {
    if (text.length > MAX_TEXT) throw new HttpError(400, 'That essay is too long.');
    const words = text.split(/\s+/).length;
    if (words < settings.minWords) {
      throw new HttpError(400, `Your essay is ${words} words; the minimum is ${settings.minWords}.`);
    }
    if (settings.wordLimit && words > settings.wordLimit) {
      throw new HttpError(400, `Your essay is ${words} words; the limit is ${settings.wordLimit}.`);
    }
  }

  const duplicate = () =>
    new HttpError(409, 'An essay has already been received for that email. Contact us if you need to change it.');
  if (await env.DB.prepare('SELECT 1 FROM submissions WHERE email = ?').bind(email).first()) throw duplicate();

  // The stored file is named by submission number only, never by the student's file name.
  const id = randomHex(4).toUpperCase();
  if (bytes) await env.FILES.put(id, bytes);
  try {
    await env.DB.prepare(
      'INSERT INTO submissions (id, name, email, essay_text, file_type, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(id, name, email, text || null, fileType, Date.now()).run();
  } catch (err) {
    if (bytes) await env.FILES.delete(id);
    if (String(err).includes('UNIQUE')) throw duplicate();
    throw err;
  }
  return json({ confirmation: id });
}
