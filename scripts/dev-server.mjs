// Local development server: static site + /api on http://localhost:8787.
// With no DATABASE_URL it uses a PGlite database stored in .local/db (no Supabase needed,
// nothing leaves this computer). It never deploys anything.
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createApp } from '../server/app.js';
import { loadConfig } from '../server/config.js';
import { ROOT, PUBLIC_EXTENSIONS } from './build.mjs';

// Minimal .env loader (KEY=value lines). Values already set in the environment win.
const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

const PORT = Number(process.env.PORT || 8787);
const config = loadConfig({ APP_ORIGINS: `http://localhost:${PORT},http://127.0.0.1:${PORT}`, ...process.env });
let db;
if (config.databaseUrl) {
  const { createDb } = await import('../server/db.js');
  db = createDb(config.databaseUrl);
  console.log('Database: DATABASE_URL (make sure this is a DEVELOPMENT database, never production)');
} else {
  const { createLocalDb } = await import('../server/pglite.js');
  mkdirSync(join(ROOT, '.local'), { recursive: true });
  db = await createLocalDb(join(ROOT, '.local', 'db'));
  // Local-only administrator token: available ONLY with the on-disk local database.
  config.devAdminToken = process.env.DEV_ADMIN_TOKEN || randomBytes(18).toString('base64url');
  console.log('Database: local PGlite in .local/db');
  console.log(`Local admin token (this run only): ${config.devAdminToken}`);
}
if (!config.codeSecret) {
  if (config.databaseUrl) throw new Error('Set CODE_HMAC_SECRET (at least 32 random characters) in .env when using DATABASE_URL.');
  // Local database only: keep a per-machine secret next to it so local codes survive restarts.
  const secretFile = join(ROOT, '.local', 'code-secret');
  if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString('hex'), { mode: 0o600 });
  config.codeSecret = readFileSync(secretFile, 'utf8').trim();
}

const { localStorageDriver, supabaseStorageDriver } = await import('../server/storage.js');
const storage = config.databaseUrl && config.supabaseServiceKey
  ? supabaseStorageDriver({ url: config.supabaseUrl, serviceKey: config.supabaseServiceKey, bucket: config.storageBucket })
  : localStorageDriver(join(ROOT, '.local', 'files'));
const api = createApp({ db, config, storage });

// Housekeeping: release credits held by abandoned jobs and apply the retention period.
const { releaseExpiredJobs } = await import('../server/access.js');
const { purgeExpired } = await import('../server/files.js');
const housekeeping = async () => {
  try {
    const released = await releaseExpiredJobs(db);
    const purged = await purgeExpired({ db, storage });
    if (released || purged.files || purged.orders) console.log(`Housekeeping: released ${released} job(s), purged ${purged.files} file(s), ${purged.orders} order(s)`);
  } catch (error) { console.error('Housekeeping failed:', error.message); }
};
housekeeping();
setInterval(housekeeping, 60 * 60 * 1000).unref();
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' };

// Serve the same allowlist the production build publishes: root *.html and assets/**.
function staticFile(pathname) {
  const rel = normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)).replace(/^[/\\]+/, '');
  if (rel.includes('..')) return null;
  const isRootHtml = !/[/\\]/.test(rel) && rel.endsWith('.html');
  const isAsset = /^assets[/\\]/.test(rel) && PUBLIC_EXTENSIONS.test(rel);
  if (!isRootHtml && !isAsset) return null;
  const file = resolve(ROOT, rel);
  return file.startsWith(ROOT) && existsSync(file) && statSync(file).isFile() ? file : null;
}

createServer(async (req, res) => {
  if (await api(req, res)) return;
  const file = staticFile(new URL(req.url, 'http://local').pathname);
  if (!file) { res.writeHead(404, { 'Content-Type': 'text/plain', ...SECURITY_HEADERS }); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
  createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`DAVELYX dev server: http://localhost:${PORT}  (admin: /admin.html, customer: /generate.html)`));
