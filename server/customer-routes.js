// Customer order, upload and download routes. Every route resolves the customer's code from the
// HttpOnly session cookie; nothing a customer sends can select another code's data.
import { AppError } from './errors.js';
import { deleteFile, deleteReference, listFiles, listReferences, readOwnedFile, setReferenceActive, storeUpload } from './files.js';
import { assertSameOrigin, readJson, readRaw, send, sendFile } from './http.js';
import { draftWeeksFromText, LIMITS as FILE_LIMITS } from './inspect.js';
import { CONSENT_VERSION, identityChanged, validateOrder } from './order.js';

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const CUSTOMER_KINDS = { logbook: ['report', 'slides', 'bundle'], student_instructions: ['report', 'slides', 'bundle'], supporting_document: ['report', 'slides', 'bundle'], report_template: ['report', 'bundle'], slides_template: ['slides', 'bundle'] };
const REFERENCE_KINDS = ['reference_report', 'reference_slides', 'reference_instructions', 'reference_template'];

export async function loadOrder(db, codeId) {
  const { rows: [o] } = await db.query('select * from siwes.orders where code_id = $1', [codeId]);
  return o || null;
}

function orderView(o) {
  if (!o) return null;
  return {
    student: o.student, training: o.training, weeks: o.weeks, references: o.student_references, instructions: o.instructions,
    consent: Boolean(o.consent_at), identityLocked: Boolean(o.identity_locked_at), updatedAt: o.updated_at,
  };
}

const uploadName = (req) => {
  try { return decodeURIComponent(String(req.headers['x-file-name'] || '')).slice(0, 200); } catch { return ''; }
};

export function customerRoutes() {
  return [
    ['GET', '/api/order', async (req, res, _m, _url, { db, customer }) => {
      const s = await customer(req);
      const [order, files] = await Promise.all([loadOrder(db, s.codeId), listFiles(db, s.codeId)]);
      const { rows: jobs } = await db.query(
        `select id, kind, status, stage, error, created_at, finished_at, validation from siwes.generation_jobs where code_id = $1 order by created_at desc limit 20`, [s.codeId]);
      send(res, 200, { product: s.product, credits: s.credits, expiresAt: s.expiresAt, order: orderView(order), files, jobs, consentVersion: CONSENT_VERSION });
    }],

    ['PUT', '/api/order', async (req, res, _m, _url, { db, config, customer }) => {
      assertSameOrigin(req, config.allowedOrigins);
      const s = await customer(req);
      const body = await readJson(req, 300 * 1024);
      const { order, warnings } = validateOrder(body, { product: s.product });
      const existing = await loadOrder(db, s.codeId);
      if (existing?.identity_locked_at && identityChanged(existing.student, order.student)) {
        throw new AppError(409, 'IDENTITY_LOCKED', 'Your name, matriculation number and institution cannot be changed after a document has been generated with this code.');
      }
      const { rows: [saved] } = await db.query(`
        insert into siwes.orders (code_id, student, training, weeks, student_references, instructions, consent_version, consent_at, delete_after)
        values ($1, $2, $3, $4, $5, $6, $7, now(), now() + make_interval(days => $8))
        on conflict (code_id) do update set student = excluded.student, training = excluded.training, weeks = excluded.weeks,
          student_references = excluded.student_references, instructions = excluded.instructions,
          consent_version = excluded.consent_version, consent_at = excluded.consent_at, updated_at = now(),
          delete_after = excluded.delete_after
        returning *`,
        [s.codeId, JSON.stringify(order.student), JSON.stringify(order.training), JSON.stringify(order.weeks), JSON.stringify(order.references),
          order.instructions, CONSENT_VERSION, config.retentionDays || 30]);
      send(res, 200, { order: orderView(saved), warnings });
    }],

    ['POST', '/api/uploads', async (req, res, _m, url, { db, storage, config, customer }) => {
      assertSameOrigin(req, config.allowedOrigins);
      const s = await customer(req);
      const kind = url.searchParams.get('kind');
      if (!CUSTOMER_KINDS[kind]) throw new AppError(400, 'BAD_KIND', 'Unknown upload type.');
      if (!CUSTOMER_KINDS[kind].includes(s.product)) throw new AppError(403, 'WRONG_PRODUCT', 'That template does not apply to the product on your code.');
      const { rows: [rl] } = await db.query(`select siwes.hit_rate_limit($1, 30, interval '1 hour') as ok`, [`upload:${s.codeId}`]);
      if (!rl.ok) throw new AppError(429, 'RATE_LIMITED', 'Too many uploads. Please wait a while and try again.');
      const buffer = await readRaw(req, FILE_LIMITS.maxBytes[kind]);
      const { file, ext, text } = await storeUpload({ db, storage, config }, { owner: 'customer', codeId: s.codeId, kind, filename: uploadName(req), buffer });
      let draftWeeks;
      if (kind === 'logbook') {
        const { extractText } = await import('./inspect.js');
        draftWeeks = draftWeeksFromText(text ?? await extractText(buffer, ext));
      }
      send(res, 201, { file, draftWeeks });
    }],

    ['DELETE', new RegExp(`^/api/uploads/${UUID}$`), async (req, res, m, _url, { db, storage, config, customer }) => {
      assertSameOrigin(req, config.allowedOrigins);
      const s = await customer(req);
      await deleteFile({ db, storage }, m[1], s.codeId);
      send(res, 200, { ok: true });
    }],

    // Re-download: no credit involved, only an ownership check.
    ['GET', new RegExp(`^/api/files/${UUID}$`), async (req, res, m, _url, { db, storage, customer }) => {
      const s = await customer(req);
      const { row, buffer } = await readOwnedFile({ db, storage }, m[1], s.codeId);
      sendFile(res, buffer, { mime: row.mime, filename: row.filename });
    }],

    // ---- Administrator reference documents ----
    ['GET', '/api/admin/references', async (req, res, _m, _url, { db, admin }) => {
      await admin(req);
      send(res, 200, { references: await listReferences(db) });
    }],
    ['POST', '/api/admin/references', async (req, res, _m, url, { db, storage, config, admin, log }) => {
      const who = await admin(req);
      const kind = url.searchParams.get('kind');
      if (!REFERENCE_KINDS.includes(kind)) throw new AppError(400, 'BAD_KIND', 'Unknown reference type.');
      const buffer = await readRaw(req, FILE_LIMITS.maxBytes[kind]);
      const { file } = await storeUpload({ db, storage, config }, { owner: 'admin', kind, filename: uploadName(req), buffer });
      log.info?.(`Admin ${who.email} uploaded reference ${kind} ${file.id}`);
      send(res, 201, { file });
    }],
    ['GET', new RegExp(`^/api/admin/references/${UUID}$`), async (req, res, m, _url, { db, storage, admin }) => {
      await admin(req);
      const { row, buffer } = await readOwnedFile({ db, storage }, m[1], null);
      sendFile(res, buffer, { mime: row.mime, filename: row.filename });
    }],
    ['POST', new RegExp(`^/api/admin/references/${UUID}/status$`), async (req, res, m, _url, { db, admin, log }) => {
      const who = await admin(req);
      const body = await readJson(req);
      if (typeof body.active !== 'boolean') throw new AppError(400, 'BAD_REQUEST', 'Send {"active": true} or {"active": false}.');
      const file = await setReferenceActive(db, m[1], body.active);
      log.info?.(`Admin ${who.email} set reference ${file.kind} ${file.id} active=${file.active}`);
      send(res, 200, { file });
    }],
    ['DELETE', new RegExp(`^/api/admin/references/${UUID}$`), async (req, res, m, _url, { db, storage, admin, log }) => {
      const who = await admin(req);
      const row = await deleteReference({ db, storage }, m[1]);
      log.info?.(`Admin ${who.email} removed reference ${row.kind} ${m[1]}`);
      send(res, 200, { ok: true });
    }],
  ];
}
