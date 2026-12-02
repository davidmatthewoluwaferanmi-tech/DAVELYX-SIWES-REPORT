import { createServer } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { createTestDb } from './pglite-db.js';

const ORIGIN = 'https://davelyx.example';
const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const fakeJwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const TOKENS = {
  admin: fakeJwt({ sub: ADMIN_ID, aal: 'aal2' }),
  adminNoMfa: fakeJwt({ sub: ADMIN_ID, aal: 'aal1' }),
  notAdmin: fakeJwt({ sub: OTHER_ID, aal: 'aal2' }),
};
// Stand-in for Supabase Auth: only these tokens are "valid".
const fakeSupabase = async (url, { headers }) => {
  const token = headers.Authorization.replace('Bearer ', '');
  const id = { [TOKENS.admin]: ADMIN_ID, [TOKENS.adminNoMfa]: ADMIN_ID, [TOKENS.notAdmin]: OTHER_ID }[token];
  expect(url).toBe('https://project.supabase.co/auth/v1/user');
  return id ? { ok: true, json: async () => ({ id }) } : { ok: false, json: async () => ({}) };
};

let db; let server; let base;
async function start(configOverrides = {}) {
  const config = { ...loadConfig({
    CODE_HMAC_SECRET: 'api-test-secret-'.padEnd(48, 'q'), SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'anon', APP_ORIGINS: ORIGIN,
  }), ...configOverrides };
  const app = createApp({ db, config, fetchImpl: fakeSupabase, log: { error() {}, info() {} } });
  const s = createServer(async (req, res) => { if (!(await app(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  return { s, url: `http://127.0.0.1:${s.address().port}` };
}

beforeAll(async () => {
  db = await createTestDb();
  await db.query('insert into siwes.admin_users (user_id, email) values ($1, $2)', [ADMIN_ID, 'owner@davelyx.example']);
  ({ s: server, url: base } = await start());
}, 60000);
afterAll(async () => { server?.close(); await db?.end(); });

const call = (path, { token, cookie, origin = ORIGIN, method = 'GET', body } = {}) => fetch(base + path, {
  method,
  headers: {
    ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}),
    ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
  },
  body: body ? JSON.stringify(body) : undefined,
});

async function issue(groups) {
  const res = await call('/api/admin/batches', { token: TOKENS.admin, method: 'POST', body: { label: 'test', groups } });
  expect(res.status).toBe(201);
  return res.json();
}

describe('administrator API protection', () => {
  it('requires a Supabase token', async () => {
    expect((await call('/api/admin/summary')).status).toBe(401);
    expect((await call('/api/admin/summary', { token: 'garbage' })).status).toBe(401);
  });
  it('requires two-factor verification', async () => {
    const res = await call('/api/admin/summary', { token: TOKENS.adminNoMfa });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('MFA_REQUIRED');
  });
  it('rejects signed-in users who are not administrators (e.g. marketplace users)', async () => {
    const res = await call('/api/admin/batches', { token: TOKENS.notAdmin, method: 'POST', body: { groups: [{ product: 'report', count: 1 }] } });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('NOT_ADMIN');
    const { rows } = await db.query('select count(*)::int as n from siwes.access_codes');
    expect(rows[0].n).toBe(0);
  });
  it('a customer session cookie gives no admin access', async () => {
    const { codes } = await issue([{ product: 'report', count: 1 }]);
    const login = await call('/api/session', { method: 'POST', body: { code: codes[0].code, product: 'report' } });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    expect((await call('/api/admin/summary', { cookie })).status).toBe(401);
  });
  it('the local development token is refused whenever a real database is configured', async () => {
    const { s, url } = await start({ devAdminToken: 'local-dev', databaseUrl: 'postgres://dev' });
    const res = await fetch(`${url}/api/admin/summary`, { headers: { Authorization: 'Bearer local-dev' } });
    expect(res.status).toBe(401);
    s.close();
  });
});

describe('administrator workflow', () => {
  it('issues a batch, lists codes without plaintext, disables and re-enables', async () => {
    const batch = await issue([{ product: 'report', count: 2, reportCredits: 2 }, { product: 'bundle', count: 1 }]);
    expect(batch.codes).toHaveLength(3);
    const list = await (await call('/api/admin/codes?limit=500', { token: TOKENS.admin })).json();
    const serialized = JSON.stringify(list);
    for (const c of batch.codes) expect(serialized).not.toContain(c.code.slice(4));
    expect(list.codes[0]).not.toHaveProperty('code_hash');

    const target = batch.codes[0];
    const dis = await call(`/api/admin/codes/${target.id}/status`, { token: TOKENS.admin, method: 'POST', body: { status: 'disabled', reason: 'Refund' } });
    expect(dis.status).toBe(200);
    const login = await call('/api/session', { method: 'POST', body: { code: target.code } });
    expect(login.status).toBe(401);
    await call(`/api/admin/codes/${target.id}/status`, { token: TOKENS.admin, method: 'POST', body: { status: 'active' } });
    expect((await call('/api/session', { method: 'POST', body: { code: target.code } })).status).toBe(200);

    const summary = await (await call('/api/admin/summary', { token: TOKENS.admin })).json();
    expect(summary.codes.total).toBeGreaterThanOrEqual(3);
    expect(summary.jobs).toMatchObject({ failed: 0 });
  });
});

describe('customer session API', () => {
  it('sets an HttpOnly, SameSite=Strict, API-scoped session cookie and reports credits', async () => {
    const { codes: [c] } = await issue([{ product: 'bundle', count: 1 }]);
    const res = await call('/api/session', { method: 'POST', body: { code: c.code, product: 'bundle' } });
    expect(res.status).toBe(200);
    const setCookie = res.headers.get('set-cookie');
    expect(setCookie).toMatch(/HttpOnly/); expect(setCookie).toMatch(/SameSite=Strict/); expect(setCookie).toMatch(/Path=\/api/);
    expect(setCookie).toMatch(/Secure/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body.product).toBe('bundle');
    expect(body.credits.slides.remaining).toBe(1);

    const cookie = setCookie.split(';')[0];
    const me = await call('/api/session', { cookie });
    expect(me.status).toBe(200);
    expect((await call('/api/session', { cookie, method: 'DELETE' })).status).toBe(200);
    expect((await call('/api/session', { cookie })).status).toBe(401);
  });
  it('blocks cross-site requests (CSRF)', async () => {
    const { codes: [c] } = await issue([{ product: 'report', count: 1 }]);
    expect((await call('/api/session', { method: 'POST', origin: 'https://evil.example', body: { code: c.code } })).status).toBe(403);
    expect((await call('/api/session', { method: 'POST', origin: null, body: { code: c.code } })).status).toBe(403);
  });
  it('returns proper 404/405/415 errors', async () => {
    expect((await call('/api/nope')).status).toBe(404);
    expect((await call('/api/session', { method: 'PUT' })).status).toBe(405);
    const res = await fetch(`${base}/api/session`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' }, body: 'x' });
    expect(res.status).toBe(415);
  });
  it('refuses to run without the code secret', async () => {
    const { s, url } = await start({ codeSecret: '' });
    expect((await fetch(`${url}/api/session`)).status).toBe(503);
    s.close();
  });
});
