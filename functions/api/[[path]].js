// Every /api/* request comes through here.
import { HttpError, json, prepare } from '../_shared/core.js';
import { config, submit } from '../_shared/public.js';
import { admin } from '../_shared/admin.js';

export async function onRequest({ request, env, params }) {
  try {
    // Reject cross-site form posts.
    const origin = request.headers.get('Origin');
    if (request.method !== 'GET' && origin !== new URL(request.url).origin) {
      throw new HttpError(403, 'Request not allowed.');
    }
    await prepare(env);
    const [first, ...rest] = params.path || [];
    if (request.method === 'GET' && first === 'config') return await config(env);
    if (request.method === 'POST' && first === 'submit') return await submit(request, env);
    if (first === 'admin') return await admin(request, env, rest);
    throw new HttpError(404, 'Not found.');
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error(err);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
}
