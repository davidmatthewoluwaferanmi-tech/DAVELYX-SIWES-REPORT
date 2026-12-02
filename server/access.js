// Access-code service: batch issuing, redemption, sessions and credit accounting.
// `db` is { query(sql, params) -> { rows }, tx(fn) } (see server/db.js and tests/server/pglite-db.js).
import { createHmac } from 'node:crypto';
import { codeHint, formatCode, generateCode, hashCode, hashToken, newSessionToken, normalizeCode, PRODUCTS } from './codes.js';
import { AppError, fromDbError } from './errors.js';

export const SESSION_HOURS = 24;
// Only FAILED code attempts count, per IP (HMAC of the IP, never stored raw), so students
// sharing a cybercafé or campus IP are not locked out by each other's successful logins.
// There is deliberately no global limit: it would let an attacker lock out every customer.
export const LIMITS = {
  redeemFailuresPerIp: { limit: 20, window: '15 minutes' },
};
const MAX_BATCH = 500;
const MAX_CREDITS = 20;

const INVALID_CODE = new AppError(401, 'INVALID_CODE', 'That access code is not valid or is no longer active. Check it and try again.');

function creditsFor(product, { reportCredits = 1, slidesCredits = 1 } = {}) {
  return {
    report: product === 'slides' ? 0 : reportCredits,
    slides: product === 'report' ? 0 : slidesCredits,
  };
}

function checkCredit(n, label) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_CREDITS) throw new AppError(400, 'BAD_CREDITS', `${label} must be a whole number from 1 to ${MAX_CREDITS}.`);
}

/**
 * Issue a batch of codes. Returns the plaintext codes ONCE; only hashes are stored.
 * groups: [{ product, count, reportCredits?, slidesCredits? }]
 */
export async function issueBatch(db, { secret, adminId = null, label = '', groups }) {
  if (!Array.isArray(groups) || groups.length === 0) throw new AppError(400, 'BAD_BATCH', 'Choose at least one product and quantity.');
  const counts = { report: 0, slides: 0, bundle: 0 };
  for (const g of groups) {
    if (!PRODUCTS.includes(g.product)) throw new AppError(400, 'BAD_PRODUCT', 'Unknown product.');
    if (!Number.isInteger(g.count) || g.count < 0) throw new AppError(400, 'BAD_COUNT', 'Quantities must be whole numbers.');
    const c = creditsFor(g.product, g);
    if (g.product !== 'slides') checkCredit(c.report, 'Report credits');
    if (g.product !== 'report') checkCredit(c.slides, 'Slides credits');
    counts[g.product] += g.count;
  }
  const total = counts.report + counts.slides + counts.bundle;
  if (total < 1 || total > MAX_BATCH) throw new AppError(400, 'BAD_COUNT', `A batch must contain between 1 and ${MAX_BATCH} codes.`);

  return db.tx(async (t) => {
    const { rows: [batch] } = await t.query(
      `insert into siwes.code_batches (label, created_by, report_codes, slides_codes, bundle_codes)
       values ($1, $2, $3, $4, $5) returning id, created_at`,
      [String(label).slice(0, 120), adminId, counts.report, counts.slides, counts.bundle]);
    const issued = [];
    for (const g of groups) {
      const c = creditsFor(g.product, g);
      for (let i = 0; i < g.count; i++) {
        const raw = generateCode();
        const { rows: [row] } = await t.query(
          `insert into siwes.access_codes (code_hash, code_hint, product, report_credits, slides_credits, batch_id)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [hashCode(raw, secret), codeHint(raw), g.product, c.report, c.slides, batch.id]);
        await t.query(`insert into siwes.credit_ledger (code_id, action, actor, note) values ($1, 'issue', $2, $3)`,
          [row.id, adminId ? `admin:${adminId}` : 'admin', `report=${c.report} slides=${c.slides}`]);
        issued.push({ id: row.id, code: formatCode(raw, g.product), product: g.product, reportCredits: c.report, slidesCredits: c.slides });
      }
    }
    return { batchId: batch.id, createdAt: batch.created_at, codes: issued };
  });
}

export function ipBucket(ip, secret) {
  return 'redeem:ip:' + createHmac('sha256', secret).update(String(ip || 'unknown')).digest('hex').slice(0, 32);
}

async function isLimited(db, bucket, { limit, window }) {
  const { rows: [r] } = await db.query('select siwes.is_rate_limited($1, $2, $3::interval) as limited', [bucket, limit, window]);
  return r.limited;
}
async function recordFailure(db, bucket, { limit, window }) {
  await db.query('select siwes.hit_rate_limit($1, $2, $3::interval)', [bucket, limit, window]);
}

function summarize(row) {
  return {
    product: row.product,
    status: row.status,
    credits: {
      report: { total: row.report_credits, used: row.report_used, reserved: row.report_reserved, remaining: row.report_credits - row.report_used - row.report_reserved },
      slides: { total: row.slides_credits, used: row.slides_used, reserved: row.slides_reserved, remaining: row.slides_credits - row.slides_used - row.slides_reserved },
    },
  };
}

/**
 * Validate a code and open a 24-hour customer session.
 * Returns { token, expiresAt, code: summary }. The token goes in an HttpOnly cookie.
 */
export async function redeemCode(db, { secret, code, product, ip }) {
  const bucket = ipBucket(ip, secret);
  if (await isLimited(db, bucket, LIMITS.redeemFailuresPerIp)) {
    throw new AppError(429, 'RATE_LIMITED', 'Too many incorrect attempts. Please wait 15 minutes and try again.');
  }
  const normalized = normalizeCode(code);
  const row = normalized
    ? (await db.query('select * from siwes.access_codes where code_hash = $1', [hashCode(normalized, secret)])).rows[0]
    : null;
  if (!row || row.status !== 'active') {
    await recordFailure(db, bucket, LIMITS.redeemFailuresPerIp);
    throw INVALID_CODE;
  }
  if (product && product !== row.product) {
    const names = { report: 'Technical Report', slides: 'Presentation Slides', bundle: 'Complete Bundle' };
    throw new AppError(403, 'PRODUCT_MISMATCH', `This code is for the ${names[row.product]}. Please choose that product to continue.`);
  }
  const token = newSessionToken();
  const { rows: [session] } = await db.query(
    `insert into siwes.customer_sessions (token_hash, code_id, expires_at)
     values ($1, $2, now() + make_interval(hours => $3)) returning expires_at`,
    [hashToken(token), row.id, SESSION_HOURS]);
  await db.query('update siwes.access_codes set first_redeemed_at = coalesce(first_redeemed_at, now()) where id = $1', [row.id]);
  return { token, expiresAt: session.expires_at, code: summarize(row) };
}

/** Resolve a session token to its code. Throws 401 if missing, expired, revoked or the code is disabled. */
export async function getSession(db, token) {
  if (!token || typeof token !== 'string' || token.length > 100) throw new AppError(401, 'NO_SESSION', 'Your session has ended. Please enter your access code again.');
  const { rows: [row] } = await db.query(
    `select s.id as session_id, s.expires_at, c.*
       from siwes.customer_sessions s join siwes.access_codes c on c.id = s.code_id
      where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and c.status = 'active'`,
    [hashToken(token)]);
  if (!row) throw new AppError(401, 'NO_SESSION', 'Your session has ended. Please enter your access code again.');
  return { sessionId: row.session_id, codeId: row.id, expiresAt: row.expires_at, ...summarize(row) };
}

export async function revokeSession(db, token) {
  await db.query('update siwes.customer_sessions set revoked_at = now() where token_hash = $1 and revoked_at is null', [hashToken(token)]);
}

export async function reserveCredit(db, codeId, kind) {
  try {
    const { rows: [r] } = await db.query('select siwes.reserve_credit($1, $2) as job_id', [codeId, kind]);
    return r.job_id;
  } catch (error) { throw fromDbError(error); }
}

export async function finishJob(db, jobId, success, errorMessage = null) {
  try {
    const { rows: [r] } = await db.query('select siwes.finish_job($1, $2, $3) as state', [jobId, success, errorMessage]);
    return r.state;
  } catch (error) { throw fromDbError(error); }
}

export async function releaseExpiredJobs(db) {
  const { rows: [r] } = await db.query('select siwes.release_expired_jobs() as n');
  return r.n;
}

export async function setCodeStatus(db, codeId, status, actor, reason = null) {
  try {
    await db.query('select siwes.set_code_status($1, $2, $3, $4)', [codeId, status, actor, reason]);
  } catch (error) { throw fromDbError(error); }
}
