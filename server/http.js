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

export async function readRaw(req, limit) {
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > limit) throw new AppError(413, 'TOO_LARGE', `The file is too large (maximum ${Math.round(limit / 1e6)} MB).`);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new AppError(413, 'TOO_LARGE', `The file is too large (maximum ${Math.round(limit / 1e6)} MB).`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function sendFile(res, buffer, { mime, filename }) {
  const safe = String(filename || 'download').replace(/[^\w.\- ()]/g, '_').slice(0, 150);
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': buffer.length,
    'Content-Disposition': `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.end(buffer);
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
  if (error instanceof AppError) return send(res, error.status, { error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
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
