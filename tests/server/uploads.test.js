import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueBatch } from '../../server/access.js';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { purgeExpired } from '../../server/files.js';
import { draftWeeksFromText, validateUpload } from '../../server/inspect.js';
import { localStorageDriver } from '../../server/storage.js';
import { docxWithDoctype, docxWithMacro, exeFile, makeDocx, makePptx, oleFile, pdfFile, VALID_ORDER, zipBomb } from './fixtures.js';
import { createTestDb } from './pglite-db.js';

const ORIGIN = 'https://davelyx.example';
const SECRET = 'uploads-test-secret-'.padEnd(48, 'u');
let db; let server; let base; let dir; let storage;

beforeAll(async () => {
  db = await createTestDb();
  dir = mkdtempSync(join(tmpdir(), 'davelyx-files-'));
  storage = localStorageDriver(dir);
  const config = loadConfig({ CODE_HMAC_SECRET: SECRET, APP_ORIGINS: ORIGIN });
  const app = createApp({ db, config, storage, log: { error() {}, info() {} } });
  server = createServer(async (req, res) => { if (!(await app(req, res))) { res.writeHead(404); res.end(); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
}, 60000);
afterAll(async () => { server?.close(); await db?.end(); rmSync(dir, { recursive: true, force: true }); });

async function customerFor(product) {
  const { codes: [c] } = await issueBatch(db, { secret: SECRET, groups: [{ product, count: 1 }] });
  const res = await fetch(`${base}/api/session`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c.code, product }) });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const req = (path, { method = 'GET', json, body, headers = {} } = {}) => fetch(base + path, {
    method,
    headers: { Cookie: cookie, Origin: ORIGIN, ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: json ? JSON.stringify(json) : body,
  });
  const upload = (kind, buffer, name) => req(`/api/uploads?kind=${kind}`, { method: 'POST', body: buffer, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name) } });
  return { code: c, req, upload };
}

describe('upload validation (hostile files)', () => {
  it('accepts real DOCX and PPTX templates and reports what can and cannot be applied', async () => {
    const docx = await validateUpload('report_template', await makeDocx([{ text: 'CHAPTER ONE', heading: 1 }, 'Body text', { text: '1.1 Background', heading: 2 }]), 'template.docx');
    expect(docx.ext).toBe('docx');
    expect(docx.inspection.applied.headings.map((h) => h.text)).toEqual(['CHAPTER ONE', '1.1 Background']);
    expect(docx.inspection.applied.pageWidthCm).toBeGreaterThan(20);
    const pptx = await validateUpload('slides_template', await makePptx(['Welcome', 'Objectives']), 'deck.pptx');
    expect(pptx.inspection.applied.slideTitles).toEqual(['Welcome', 'Objectives']);
    expect(pptx.inspection.unsupported.join(' ')).toMatch(/Slide master/);
  });

  it('accepts a PDF template but states clearly that it cannot be applied automatically', async () => {
    const pdf = await validateUpload('report_template', pdfFile(), 'format.pdf');
    expect(pdf.inspection.unsupported[0]).toMatch(/cannot be read automatically/);
  });

  it.each([
    ['macro-enabled document', docxWithMacro, /macros/],
    ['XML entity (XXE) payload', docxWithDoctype, /unsupported XML/],
    ['legacy/encrypted Office file', async () => oleFile(), /not supported/],
    ['renamed executable', async () => exeFile(), /not supported/],
  ])('rejects a %s', async (_name, make, message) => {
    await expect(validateUpload('report_template', await make(), 'file.docx')).rejects.toThrow(message);
  });

  it('rejects a zip bomb', async () => {
    await expect(validateUpload('report_template', await zipBomb(), 'bomb.docx')).rejects.toThrow(/unsafe size|too large/);
  }, 60000);

  it('rejects wrong types for the upload slot and mismatched extensions', async () => {
    await expect(validateUpload('slides_template', await makeDocx(['x']), 'x.docx')).rejects.toThrow(/\.pptx/);
    await expect(validateUpload('report_template', await makeDocx(['x']), 'x.pdf')).rejects.toThrow(/does not match/);
  });

  it('drafts weeks from logbook text for the student to review', () => {
    const weeks = draftWeeksFromText('WEEK ONE\nMonday: Orientation\nTuesday - Cable crimping\nWeek 2: 8th–12th June 2026\n• Configured VLANs');
    expect(weeks).toEqual([
      { week: 1, dates: '', activities: [{ text: 'Orientation', role: '' }, { text: 'Cable crimping', role: '' }] },
      { week: 2, dates: '8th–12th June 2026', activities: [{ text: 'Configured VLANs', role: '' }] },
    ]);
  });
});

describe('customer order and files API', () => {
  it('saves the order, uploads a logbook, lists and re-downloads it', async () => {
    const c = await customerFor('report');
    const save = await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    expect(save.status).toBe(200);
    const logbook = await makeDocx(['Week 1', 'Monday: Orientation', 'Week 2', 'Configured VLANs']);
    const up = await c.upload('logbook', logbook, 'My Logbook.docx');
    expect(up.status).toBe(201);
    const { file, draftWeeks } = await up.json();
    expect(draftWeeks.map((w) => w.week)).toEqual([1, 2]);
    expect(file.filename).toBe('My Logbook.docx');

    const state = await (await c.req('/api/order')).json();
    expect(state.order.student.full_name).toBe('Adaeze Okafor');
    expect(state.files.map((f) => f.id)).toEqual([file.id]);
    const dl = await c.req(`/api/files/${file.id}`);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-disposition')).toMatch(/attachment/);
    expect(Buffer.from(await dl.arrayBuffer()).equals(logbook)).toBe(true);
  });

  it('returns field-level errors for an invalid order', async () => {
    const c = await customerFor('report');
    const res = await c.req('/api/order', { method: 'PUT', json: { ...VALID_ORDER, consent: false } });
    expect(res.status).toBe(422);
    expect((await res.json()).details.map((d) => d.field)).toContain('consent');
  });

  it('one customer can never read or delete another customer\'s files', async () => {
    const a = await customerFor('report');
    const b = await customerFor('report');
    const { file } = await (await a.upload('logbook', Buffer.from('Week 1\nOrientation'), 'log.txt')).json();
    expect((await b.req(`/api/files/${file.id}`)).status).toBe(404);
    expect((await b.req(`/api/uploads/${file.id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await fetch(`${base}/api/files/${file.id}`)).status).toBe(401); // no session at all
    expect((await a.req(`/api/files/${file.id}`)).status).toBe(200);
  });

  it('enforces product-specific templates (a report code cannot upload a slide template)', async () => {
    const c = await customerFor('report');
    expect((await c.upload('slides_template', await makePptx(), 'deck.pptx')).status).toBe(403);
    const s = await customerFor('slides');
    expect((await s.upload('slides_template', await makePptx(), 'deck.pptx')).status).toBe(201);
  });

  it('replacing a template removes the old file', async () => {
    const c = await customerFor('bundle');
    const first = await (await c.upload('report_template', await makeDocx(['A']), 'a.docx')).json();
    await c.upload('report_template', await makeDocx(['B']), 'b.docx');
    const state = await (await c.req('/api/order')).json();
    expect(state.files.filter((f) => f.kind === 'report_template').map((f) => f.filename)).toEqual(['b.docx']);
    expect((await c.req(`/api/files/${first.file.id}`)).status).toBe(404);
  });

  it('locks name, matric number and institution once a document has been generated', async () => {
    const c = await customerFor('report');
    await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    await db.query('update siwes.orders set identity_locked_at = now() where code_id = $1', [c.code.id]);
    const changed = structuredClone(VALID_ORDER);
    changed.student.full_name = 'Someone Else';
    expect((await c.req('/api/order', { method: 'PUT', json: changed })).status).toBe(409);
    const ok = structuredClone(VALID_ORDER);
    ok.weeks[0].activities[0].text = 'Orientation, safety briefing and site tour';
    expect((await c.req('/api/order', { method: 'PUT', json: ok })).status).toBe(200);
  });

  it('retention purge deletes expired customer files from storage and the database', async () => {
    const c = await customerFor('report');
    const { file } = await (await c.upload('logbook', Buffer.from('Week 1\nOrientation'), 'log.txt')).json();
    await db.query(`update siwes.files set delete_after = now() - interval '1 day' where id = $1`, [file.id]);
    const result = await purgeExpired({ db, storage });
    expect(result.files).toBeGreaterThanOrEqual(1);
    expect((await c.req(`/api/files/${file.id}`)).status).toBe(404);
  });
});
