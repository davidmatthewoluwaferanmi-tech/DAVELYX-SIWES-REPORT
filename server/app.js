// API router. Framework-free so the same handler runs in the local dev server, any Node host,
// or a serverless adapter. Returns false for non-/api requests.
import { getSession, issueBatch, redeemCode, revokeSession, SESSION_HOURS, setCodeStatus } from './access.js';
import { adminSummary, listCodes, listJobs } from './admin.js';
import { customerRoutes } from './customer-routes.js';
import { jobRoutes } from './jobs.js';
import { requireAdmin } from './admin-auth.js';
import { safeEqual } from './codes.js';
import { AppError } from './errors.js';
import { assertSameOrigin, bearerToken, clientIp, parseCookies, readJson, send, sendError, SESSION_COOKIE, sessionCookie } from './http.js';

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

export function createApp({ db, config, storage, fetchImpl = fetch, log = console, extraRoutes = [], generation = {} }) {
  const ctx = { db, config, storage, fetchImpl, log };

  const customer = async (req) => {
    const token = parseCookies(req)[SESSION_COOKIE];
    return getSession(db, token);
  };
  const admin = (req) => {
    // Local development only: scripts/dev-server.mjs sets devAdminToken solely when running on the
    // on-disk PGlite database bound to 127.0.0.1. It is never set when DATABASE_URL is configured.
    if (config.devAdminToken && !config.databaseUrl && safeEqual(bearerToken(req) || '', config.devAdminToken)) {
      return Promise.resolve({ id: null, email: 'local-dev-admin' });
    }
    return requireAdmin(req, {
      db, supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.supabaseAnonKey, requireMfa: config.requireAdminMfa, fetchImpl,
    });
  };

  const routes = [
    // ---- Customer: access-code session ----
    ['POST', '/api/session', async (req, res) => {
      assertSameOrigin(req, config.allowedOrigins);
      const body = await readJson(req, 4096);
      const result = await redeemCode(db, { secret: config.codeSecret, code: body.code, product: body.product, ip: clientIp(req, config) });
      send(res, 200, { product: result.code.product, credits: result.code.credits, expiresAt: result.expiresAt }, {
        'Set-Cookie': sessionCookie(result.token, { secure: config.secureCookies, maxAgeSeconds: SESSION_HOURS * 3600 }),
      });
    }],
    ['GET', '/api/session', async (req, res) => {
      const s = await customer(req);
      send(res, 200, { product: s.product, credits: s.credits, expiresAt: s.expiresAt });
    }],
    ['DELETE', '/api/session', async (req, res) => {
      assertSameOrigin(req, config.allowedOrigins);
      const token = parseCookies(req)[SESSION_COOKIE];
      if (token) await revokeSession(db, token);
      send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', { secure: config.secureCookies, maxAgeSeconds: 0 }) });
    }],

    // ---- Administrator ----
    ['GET', '/api/admin/me', async (req, res) => send(res, 200, await admin(req))],
    ['GET', '/api/admin/summary', async (req, res) => { await admin(req); send(res, 200, await adminSummary(db)); }],
    ['GET', '/api/admin/codes', async (req, res, _m, url) => {
      await admin(req);
      const q = url.searchParams;
      send(res, 200, { codes: await listCodes(db, { status: q.get('status'), product: q.get('product'), hint: q.get('hint'), limit: q.get('limit'), offset: q.get('offset') }) });
    }],
    ['POST', '/api/admin/batches', async (req, res) => {
      const who = await admin(req);
      const body = await readJson(req, 8192);
      const groups = (Array.isArray(body.groups) ? body.groups : []).map((g) => ({
        product: g.product, count: Number(g.count), reportCredits: g.reportCredits === undefined ? 1 : Number(g.reportCredits),
        slidesCredits: g.slidesCredits === undefined ? 1 : Number(g.slidesCredits),
      })).filter((g) => g.count > 0);
      const result = await issueBatch(db, { secret: config.codeSecret, adminId: who.id, label: body.label || '', groups });
      log.info?.(`Admin ${who.email} issued batch ${result.batchId} (${result.codes.length} codes)`);
      send(res, 201, result);
    }],
    ['POST', new RegExp(`^/api/admin/codes/${UUID}/status$`), async (req, res, m) => {
      const who = await admin(req);
      const body = await readJson(req, 2048);
      if (!['active', 'disabled'].includes(body.status)) throw new AppError(400, 'BAD_STATUS', 'Status must be active or disabled.');
      await setCodeStatus(db, m[1], body.status, `admin:${who.id}`, body.reason ? String(body.reason) : null);
      send(res, 200, { ok: true });
    }],
    ['GET', '/api/admin/jobs', async (req, res, _m, url) => {
      await admin(req);
      send(res, 200, { jobs: await listJobs(db, { status: url.searchParams.get('status'), limit: url.searchParams.get('limit') }) });
    }],
    ...[...customerRoutes(), ...jobRoutes(generation), ...extraRoutes].map((r) => [r[0], r[1], (req, res, m, url) => r[2](req, res, m, url, { ...ctx, customer, admin })]),
  ];

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    if (!url.pathname.startsWith('/api/')) return false;
    try {
      let pathMatched = false;
      for (const [method, pattern, handler] of routes) {
        const m = typeof pattern === 'string' ? (pattern === url.pathname ? [url.pathname] : null) : pattern.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (method !== req.method) continue;
        if (!config.codeSecret || config.codeSecret.length < 32) throw new AppError(503, 'NOT_CONFIGURED', 'The service is not configured yet.');
        await handler(req, res, m, url);
        return true;
      }
      throw pathMatched ? new AppError(405, 'METHOD', 'Method not allowed.') : new AppError(404, 'NOT_FOUND', 'Not found.');
    } catch (error) {
      sendError(res, error, log);
      return true;
    }
  };
}
