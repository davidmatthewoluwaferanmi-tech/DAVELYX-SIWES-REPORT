// Minimal, dependency-free HTTP helpers shared by every route.
import { AppError } from './errors.js';

export const SESSION_COOKIE = 'dvx_s';
const MAX_JSON_BYTES = 200 * 1024;

export async function readJson(req, limit = MAX_JSON_BYTES) {
  const type = String(req.headers['content-type'] || '');
  if (!type.startsWith('application/json')) throw new AppError(415, 'BAD_CONTENT_TYPE', 'Expected JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new AppError(413, 'TOO_LARGE', 'The request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw new AppError(400, 'BAD_JSON', 'Malformed JSON.'); }
}

export function send(res, status, body, headers = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

export function sendError(res, error, log = console) {
  if (error instanceof AppError) return send(res, error.status, { error: error.message, code: error.code });
  log.error?.('Unhandled API error:', error);
  return send(res, 500, { error: 'Something went wrong. Please try again.', code: 'INTERNAL' });
}

export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token, { secure, maxAgeSeconds }) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/api',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
    secure ? 'Secure' : null,
  ].filter(Boolean).join('; ');
}

export function clientIp(req, { trustProxy }) {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket?.remoteAddress || 'unknown';
}

// CSRF defence for cookie-authenticated, state-changing requests: the browser's Origin
// header must match the site. (The cookie is also SameSite=Strict.)
export function assertSameOrigin(req, allowedOrigins) {
  const method = req.method || 'GET';
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return;
  const origin = req.headers.origin;
  if (!origin || !allowedOrigins.includes(origin)) throw new AppError(403, 'BAD_ORIGIN', 'Request blocked.');
}

export function bearerToken(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ''));
  return m ? m[1] : null;
}
