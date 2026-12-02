// Storing, listing, reading and deleting files with ownership enforced in every query.
import { createHash, randomUUID } from 'node:crypto';
import { AppError } from './errors.js';
import { validateUpload } from './inspect.js';

const PUBLIC_FIELDS = 'id, kind, filename, mime, size_bytes, inspection, created_at, job_id';

export function safeFilename(name, ext) {
  const base = String(name || '').replace(/\.[^.]*$/, '').replace(/[^\w\- ()]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'document';
  return `${base}.${ext}`;
}

/** Validate and store an upload. Replaces any earlier active file of the same kind for that owner. */
export async function storeUpload({ db, storage, config }, { owner, codeId = null, kind, filename, buffer }) {
  const { ext, mime, inspection } = await validateUpload(kind, buffer, filename);
  const id = randomUUID();
  const key = owner === 'admin' ? `references/${id}.${ext}` : `customers/${codeId}/${id}.${ext}`;
  await storage.put(key, buffer, mime);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const { text, ...storedInspection } = inspection; // never keep extracted text in the database row
  const previous = await db.query(
    `select id, storage_key from siwes.files where owner = $1 and kind = $2 and active and deleted_at is null and ${owner === 'admin' ? 'code_id is null' : 'code_id = $3'} order by created_at`,
    owner === 'admin' ? [owner, kind] : [owner, kind, codeId]);
  const { rows: [row] } = await db.query(
    `insert into siwes.files (id, code_id, owner, kind, filename, mime, size_bytes, sha256, storage_key, inspection, delete_after)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $3 = 'admin' then null else now() + make_interval(days => $11) end)
     returning ${PUBLIC_FIELDS}`,
    [id, codeId, owner, kind, safeFilename(filename, ext), mime, buffer.length, sha256, key, JSON.stringify(storedInspection), config.retentionDays || 30]);
  // Most kinds hold one file (a new upload replaces the old); supporting documents keep the latest five.
  const replaced = kind === 'supporting_document' ? previous.rows.slice(0, Math.max(0, previous.rows.length - 4)) : previous.rows;
  for (const p of replaced) {
    if (owner === 'admin') await db.query('update siwes.files set active = false where id = $1', [p.id]); // keep history of references
    else await deleteFile({ db, storage }, p.id, codeId);
  }
  return { file: row, ext, text };
}

export async function listFiles(db, codeId) {
  const { rows } = await db.query(
    `select ${PUBLIC_FIELDS} from siwes.files where code_id = $1 and deleted_at is null and active order by created_at`, [codeId]);
  return rows;
}

export async function listReferences(db) {
  const { rows } = await db.query(
    `select ${PUBLIC_FIELDS}, active from siwes.files where owner = 'admin' and deleted_at is null order by kind, created_at desc`);
  return rows;
}

/** Make one reference version the one generation uses (deactivating the others of its kind), or switch it off. */
export async function setReferenceActive(db, fileId, active) {
  return db.tx(async (t) => {
    const { rows: [row] } = await t.query(`select id, kind from siwes.files where id = $1 and owner = 'admin' and deleted_at is null for update`, [fileId]);
    if (!row) throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
    if (active) await t.query(`update siwes.files set active = false where owner = 'admin' and kind = $1 and id <> $2 and deleted_at is null`, [row.kind, fileId]);
    const { rows: [out] } = await t.query(`update siwes.files set active = $2 where id = $1 returning ${PUBLIC_FIELDS}, active`, [fileId, Boolean(active)]);
    return out;
  });
}

/** Permanently remove an administrator reference document (row marked deleted, stored bytes removed). */
export async function deleteReference({ db, storage }, fileId) {
  const { rows: [row] } = await db.query(
    `update siwes.files set deleted_at = now(), active = false where id = $1 and owner = 'admin' and deleted_at is null returning storage_key, kind`, [fileId]);
  if (!row) throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
  await storage.remove(row.storage_key).catch(() => {});
  return row;
}

/** Read a file the caller owns. codeId = null means administrator access to reference documents. */
export async function readOwnedFile({ db, storage }, fileId, codeId) {
  const { rows: [row] } = await db.query(
    `select * from siwes.files where id = $1 and deleted_at is null and ${codeId ? 'code_id = $2' : "owner = 'admin'"}`,
    codeId ? [fileId, codeId] : [fileId]);
  if (!row) throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
  return { row, buffer: await storage.get(row.storage_key) };
}

export async function deleteFile({ db, storage }, fileId, codeId) {
  const { rows: [row] } = await db.query(
    `update siwes.files set deleted_at = now(), active = false where id = $1 and code_id = $2 and owner = 'customer' and deleted_at is null returning storage_key`,
    [fileId, codeId]);
  if (!row) throw new AppError(404, 'FILE_NOT_FOUND', 'File not found.');
  await storage.remove(row.storage_key).catch(() => {});
}

/** Retention: delete expired customer files and orders. Safe to run repeatedly (e.g. daily). */
export async function purgeExpired({ db, storage }) {
  const { rows } = await db.query('select id, storage_key from siwes.expired_customer_files()');
  for (const f of rows) {
    await storage.remove(f.storage_key).catch(() => {});
    await db.query('update siwes.files set deleted_at = now(), active = false where id = $1', [f.id]);
  }
  const { rows: orders } = await db.query('delete from siwes.orders where delete_after < now() returning id');
  return { files: rows.length, orders: orders.length };
}
