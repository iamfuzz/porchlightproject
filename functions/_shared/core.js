// Shared helpers for the API. Nothing here is served as a public file.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS submissions (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
     essay_text TEXT, file_type TEXT, status TEXT NOT NULL DEFAULT 'received', created_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS scores (
     submission_id TEXT NOT NULL, grader TEXT NOT NULL, points TEXT NOT NULL, total REAL NOT NULL,
     PRIMARY KEY (submission_id, grader))`,
  `CREATE TABLE IF NOT EXISTS admins (
     email TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL,
     must_change INTEGER NOT NULL DEFAULT 1, failures INTEGER NOT NULL DEFAULT 0,
     locked_until INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS reviewers (email TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
];

let schemaReady = false;

export async function prepare(env) {
  for (const name of ['DB', 'FILES', 'SESSION_SECRET']) {
    if (!env[name]) throw new HttpError(503, `Site setup is incomplete (${name} is missing).`);
  }
  if (!schemaReady) {
    await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
    schemaReady = true;
  }
}

// Deadline, word limit and judging criteria are entered by an admin, not hard-coded.
export async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const s = Object.fromEntries(results.map((r) => [r.key, r.value]));
  return {
    deadline: s.deadline ?? '2027-02-28',
    minWords: Number(s.minWords ?? 400),
    wordLimit: Number(s.wordLimit ?? 750),
    criteria: s.criteria ? JSON.parse(s.criteria) : [],
    revealed: s.revealed === '1',
  };
}

export const setSetting = (env, key, value) =>
  env.DB.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2')
    .bind(key, value)
    .run();

// A cleared deadline closes submissions. The deadline day counts, in Hayesville (Eastern) time.
export function isOpen(deadline, now = new Date()) {
  if (!deadline) return false;
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  return today <= deadline;
}

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256 = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));

// The iteration count is kept low to fit the free plan's CPU limit. SESSION_SECRET is mixed in,
// so a copy of the database alone is not enough to guess passwords.
export async function hashPassword(env, password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt + env.SESSION_SECRET), iterations: 10000 },
    key,
    256,
  );
  return hex(bits);
}

export function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
