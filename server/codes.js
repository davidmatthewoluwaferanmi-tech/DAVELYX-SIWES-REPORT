// Access-code primitives. Codes are 20 Crockford base32 symbols (100 bits of CSPRNG output),
// shown with a cosmetic product prefix, e.g. RPT-7KQ2M-X9D4F-0B1ZC-H8T3W.
// Only HMAC-SHA256(secret, normalisedCode) is ever stored.
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford: no I, L, O, U
export const CODE_LENGTH = 20;
export const PRODUCTS = ['report', 'slides', 'bundle'];
export const PREFIX = { report: 'RPT', slides: 'SLD', bundle: 'BND' };
const PREFIXES = new Set(Object.values(PREFIX));

export function generateCode() {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

export function formatCode(raw, product) {
  const groups = raw.match(/.{1,5}/g).join('-');
  return `${PREFIX[product]}-${groups}`;
}

// Accepts what a customer might type: lower case, spaces, dashes, the prefix, and the
// commonly confused letters O/I/L (mapped as Crockford specifies). Returns null if invalid.
export function normalizeCode(input) {
  if (typeof input !== 'string' || input.length > 64) return null;
  let s = input.toUpperCase().replace(/[\s-]/g, '');
  const prefix = s.slice(0, 3);
  if (s.length === CODE_LENGTH + 3 && PREFIXES.has(prefix)) s = s.slice(3);
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== CODE_LENGTH) return null;
  for (const ch of s) if (!ALPHABET.includes(ch)) return null;
  return s;
}

export function hashCode(normalized, secret) {
  if (!secret || secret.length < 32) throw new Error('CODE_HMAC_SECRET must be at least 32 characters');
  return createHmac('sha256', secret).update(`siwes-code:v1:${normalized}`).digest('hex');
}

export function codeHint(normalized) {
  return normalized.slice(-4);
}

// Customer session tokens: 256 random bits; only the SHA-256 is stored.
export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}
export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}
