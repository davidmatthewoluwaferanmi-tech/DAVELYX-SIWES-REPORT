import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { finishJob, getSession, issueBatch, LIMITS, redeemCode, releaseExpiredJobs, reserveCredit, revokeSession, setCodeStatus } from '../../server/access.js';
import { hashCode, normalizeCode } from '../../server/codes.js';
import { createTestDb } from './pglite-db.js';

const SECRET = 'unit-test-hmac-secret-'.padEnd(48, 'z');
let db;

beforeAll(async () => { db = await createTestDb(); }, 60000);
afterAll(async () => { await db?.end(); });
beforeEach(async () => {
  await db.query('truncate siwes.rate_limits');
});

async function oneCode(product = 'report', extra = {}) {
  const { codes } = await issueBatch(db, { secret: SECRET, groups: [{ product, count: 1, ...extra }] });
  return codes[0];
}
const codeRow = async (id) => (await db.query('select * from siwes.access_codes where id = $1', [id])).rows[0];

describe('issuing codes', () => {
  it('issues the first batch of 100 codes split across products and stores only hashes', async () => {
    const result = await issueBatch(db, {
      secret: SECRET, label: 'Launch batch',
      groups: [{ product: 'report', count: 50 }, { product: 'slides', count: 20 }, { product: 'bundle', count: 30 }],
    });
    expect(result.codes).toHaveLength(100);
    expect(new Set(result.codes.map((c) => c.code)).size).toBe(100);
    expect(result.codes.filter((c) => c.product === 'bundle').every((c) => c.code.startsWith('BND-') && c.reportCredits === 1 && c.slidesCredits === 1)).toBe(true);

    const { rows } = await db.query('select code_hash, code_hint from siwes.access_codes where batch_id = $1', [result.batchId]);
    expect(rows).toHaveLength(100);
    const plaintexts = new Set(result.codes.map((c) => normalizeCode(c.code)));
    for (const r of rows) {
      expect(plaintexts.has(r.code_hash)).toBe(false); // never stored in clear
      expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
    }
    const { rows: [batch] } = await db.query('select * from siwes.code_batches where id = $1', [result.batchId]);
    expect([batch.report_codes, batch.slides_codes, batch.bundle_codes]).toEqual([50, 20, 30]);
  });

  it('supports multi-credit codes', async () => {
    const c = await oneCode('report', { reportCredits: 2 });
    expect(c.reportCredits).toBe(2);
    expect((await codeRow(c.id)).report_credits).toBe(2);
  });

  it('rejects invalid batches', async () => {
    await expect(issueBatch(db, { secret: SECRET, groups: [] })).rejects.toThrow(/at least one/);
    await expect(issueBatch(db, { secret: SECRET, groups: [{ product: 'essay', count: 1 }] })).rejects.toThrow(/Unknown product/);
    await expect(issueBatch(db, { secret: SECRET, groups: [{ product: 'report', count: 501 }] })).rejects.toThrow(/between 1 and 500/);
    await expect(issueBatch(db, { secret: SECRET, groups: [{ product: 'report', count: 1, reportCredits: 0 }] })).rejects.toThrow(/1 to 20/);
  });

  it('the database itself refuses a report code carrying slide credits', async () => {
    await expect(db.query(
      `insert into siwes.access_codes (code_hash, code_hint, product, report_credits, slides_credits) values ($1, 'X', 'report', 1, 1)`,
      [hashCode('A'.repeat(20), SECRET)])).rejects.toThrow(/product_matches_credits/);
  });
});

describe('redeeming codes', () => {
  it('accepts a valid code typed loosely and opens a 24-hour session', async () => {
    const c = await oneCode('bundle');
    const typed = c.code.toLowerCase().replace(/-/g, ' ');
    const r = await redeemCode(db, { secret: SECRET, code: typed, product: 'bundle', ip: '1.1.1.1' });
    expect(r.token.length).toBeGreaterThan(40);
    expect(r.code.product).toBe('bundle');
    expect(r.code.credits.report.remaining).toBe(1);
    expect(r.code.credits.slides.remaining).toBe(1);
    const hours = (new Date(r.expiresAt) - Date.now()) / 3.6e6;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);

    const s = await getSession(db, r.token);
    expect(s.codeId).toBe(c.id);
    const { rows } = await db.query('select token_hash from siwes.customer_sessions where code_id = $1', [c.id]);
    expect(rows[0].token_hash).not.toBe(r.token); // token stored hashed
  });

  it('rejects unknown codes with a generic message', async () => {
    await expect(redeemCode(db, { secret: SECRET, code: 'RPT-AAAAA-AAAAA-AAAAA-AAAAA', ip: '2.2.2.2' })).rejects.toMatchObject({ status: 401, code: 'INVALID_CODE' });
    await expect(redeemCode(db, { secret: SECRET, code: 'nonsense', ip: '2.2.2.2' })).rejects.toMatchObject({ status: 401 });
  });

  it('enforces the purchased product (a report code cannot open the bundle flow)', async () => {
    const c = await oneCode('report');
    await expect(redeemCode(db, { secret: SECRET, code: c.code, product: 'bundle', ip: '3.3.3.3' }))
      .rejects.toMatchObject({ status: 403, code: 'PRODUCT_MISMATCH' });
  });

  it('rate-limits repeated failures per IP, without blocking other IPs', async () => {
    const good = await oneCode('report');
    for (let i = 0; i < LIMITS.redeemFailuresPerIp.limit; i++) {
      await expect(redeemCode(db, { secret: SECRET, code: 'RPT-ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ', ip: '9.9.9.9' })).rejects.toMatchObject({ status: 401 });
    }
    // Now even a correct code is refused from that IP until the window passes...
    await expect(redeemCode(db, { secret: SECRET, code: good.code, ip: '9.9.9.9' })).rejects.toMatchObject({ status: 429 });
    // ...but another student on a different IP is unaffected.
    await expect(redeemCode(db, { secret: SECRET, code: good.code, ip: '8.8.8.8' })).resolves.toHaveProperty('token');
  });

  it('successful logins from a shared IP do not count towards the limit', async () => {
    const c = await oneCode('slides');
    for (let i = 0; i < LIMITS.redeemFailuresPerIp.limit + 5; i++) {
      await redeemCode(db, { secret: SECRET, code: c.code, ip: '7.7.7.7' });
    }
  });

  it('expired and revoked sessions are refused', async () => {
    const c = await oneCode('report');
    const a = await redeemCode(db, { secret: SECRET, code: c.code, ip: '4.4.4.4' });
    await db.query(`update siwes.customer_sessions set expires_at = now() - interval '1 second' where code_id = $1`, [c.id]);
    await expect(getSession(db, a.token)).rejects.toMatchObject({ status: 401 });

    const b = await redeemCode(db, { secret: SECRET, code: c.code, ip: '4.4.4.4' });
    await revokeSession(db, b.token);
    await expect(getSession(db, b.token)).rejects.toMatchObject({ status: 401 });
    await expect(getSession(db, 'forged-token')).rejects.toMatchObject({ status: 401 });
  });
});

describe('credit accounting', () => {
  it('success consumes exactly one credit; the next attempt is refused', async () => {
    const c = await oneCode('report');
    const job = await reserveCredit(db, c.id, 'report');
    expect(await codeRow(c.id)).toMatchObject({ report_reserved: 1, report_used: 0 });
    expect(await finishJob(db, job, true)).toBe('consumed');
    expect(await codeRow(c.id)).toMatchObject({ report_reserved: 0, report_used: 1 });
    await expect(reserveCredit(db, c.id, 'report')).rejects.toMatchObject({ code: 'NO_CREDITS' });
  });

  it('a failed generation releases the credit so the customer can retry', async () => {
    const c = await oneCode('report');
    const job = await reserveCredit(db, c.id, 'report');
    expect(await finishJob(db, job, false, 'OpenAI timeout')).toBe('released');
    expect(await codeRow(c.id)).toMatchObject({ report_reserved: 0, report_used: 0 });
    const retry = await reserveCredit(db, c.id, 'report');
    expect(await finishJob(db, retry, true)).toBe('consumed');
  });

  it('finishing a job twice (refresh, retry, replay) never moves credits again', async () => {
    const c = await oneCode('report', { reportCredits: 2 });
    const job = await reserveCredit(db, c.id, 'report');
    await finishJob(db, job, true);
    expect(await finishJob(db, job, true)).toBe('consumed');
    expect(await finishJob(db, job, false)).toBe('consumed'); // cannot "un-use" to regain a credit
    expect(await codeRow(c.id)).toMatchObject({ report_used: 1, report_reserved: 0 });
  });

  it('refuses a second simultaneous job for the same product (double-click protection)', async () => {
    const c = await oneCode('report', { reportCredits: 2 });
    await reserveCredit(db, c.id, 'report');
    await expect(reserveCredit(db, c.id, 'report')).rejects.toMatchObject({ code: 'JOB_IN_PROGRESS' });
  });

  it('many parallel reservations against one credit: exactly one succeeds', async () => {
    const c = await oneCode('report');
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => reserveCredit(db, c.id, 'report')));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await codeRow(c.id)).toMatchObject({ report_reserved: 1, report_used: 0 });
  });

  it('a bundle allows one report and one slide deck, and nothing more', async () => {
    const c = await oneCode('bundle');
    await finishJob(db, await reserveCredit(db, c.id, 'report'), true);
    await finishJob(db, await reserveCredit(db, c.id, 'slides'), true);
    await expect(reserveCredit(db, c.id, 'report')).rejects.toMatchObject({ code: 'NO_CREDITS' });
    await expect(reserveCredit(db, c.id, 'slides')).rejects.toMatchObject({ code: 'NO_CREDITS' });
  });

  it('a report code cannot be used for slides', async () => {
    const c = await oneCode('report');
    await expect(reserveCredit(db, c.id, 'slides')).rejects.toMatchObject({ code: 'WRONG_PRODUCT' });
  });

  it('counters cannot be pushed past the allowance even by a direct database write', async () => {
    const c = await oneCode('report');
    await expect(db.query('update siwes.access_codes set report_used = 5 where id = $1', [c.id])).rejects.toThrow(/report_within_credits/);
  });

  it('expired leases (crashed server, closed browser) release their credit', async () => {
    const c = await oneCode('slides');
    const job = await reserveCredit(db, c.id, 'slides');
    await db.query(`update siwes.generation_jobs set lease_until = now() - interval '1 minute' where id = $1`, [job]);
    expect(await releaseExpiredJobs(db)).toBeGreaterThanOrEqual(1);
    expect(await codeRow(c.id)).toMatchObject({ slides_reserved: 0, slides_used: 0 });
    const { rows: [j] } = await db.query('select status, credit_state, error from siwes.generation_jobs where id = $1', [job]);
    expect(j).toMatchObject({ status: 'failed', credit_state: 'released', error: 'Timed out' });
  });
});

describe('administration and audit', () => {
  it('disabling a code blocks redemption, ends sessions and blocks new jobs; re-enabling restores it', async () => {
    const c = await oneCode('report');
    const r = await redeemCode(db, { secret: SECRET, code: c.code, ip: '5.5.5.5' });
    await setCodeStatus(db, c.id, 'disabled', 'admin:test', 'Refunded');
    await expect(getSession(db, r.token)).rejects.toMatchObject({ status: 401 });
    await expect(redeemCode(db, { secret: SECRET, code: c.code, ip: '5.5.5.5' })).rejects.toMatchObject({ status: 401 });
    await expect(reserveCredit(db, c.id, 'report')).rejects.toMatchObject({ code: 'CODE_INACTIVE' });
    await setCodeStatus(db, c.id, 'active', 'admin:test');
    await expect(redeemCode(db, { secret: SECRET, code: c.code, ip: '5.5.5.5' })).resolves.toHaveProperty('token');
  });

  it('records every credit movement in an append-only ledger', async () => {
    const c = await oneCode('report', { reportCredits: 2 });
    await finishJob(db, await reserveCredit(db, c.id, 'report'), false, 'boom');
    await finishJob(db, await reserveCredit(db, c.id, 'report'), true);
    const { rows } = await db.query('select action, delta_used, delta_reserved from siwes.credit_ledger where code_id = $1 order by id', [c.id]);
    expect(rows.map((r) => r.action)).toEqual(['issue', 'reserve', 'release', 'reserve', 'consume']);
    const used = rows.reduce((s, r) => s + r.delta_used, 0);
    const reserved = rows.reduce((s, r) => s + r.delta_reserved, 0);
    expect(await codeRow(c.id)).toMatchObject({ report_used: used, report_reserved: reserved });
    await expect(db.query('delete from siwes.credit_ledger where code_id = $1', [c.id])).rejects.toThrow(/append-only/);
    await expect(db.query(`update siwes.credit_ledger set delta_used = 0 where code_id = $1`, [c.id])).rejects.toThrow(/append-only/);
  });

  it('API roles (anon / authenticated) have no access to the siwes schema', async () => {
    const { rows } = await db.query(`
      select r.rolname, has_schema_privilege(r.rolname, 'siwes', 'USAGE') as usage,
             has_table_privilege(r.rolname, 'siwes.access_codes', 'SELECT') as can_select
        from pg_roles r where r.rolname in ('anon', 'authenticated')`);
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ usage: false, can_select: false });
    const { rows: rls } = await db.query(`select relname, relrowsecurity from pg_class where relnamespace = 'siwes'::regnamespace and relkind = 'r'`);
    expect(rls.every((t) => t.relrowsecurity)).toBe(true);
  });
});
