import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueBatch } from '../../server/access.js';
import { offlineLlm, openaiLlm, TransientAiError } from '../../server/ai/llm.js';
import { createApp } from '../../server/app.js';
import { loadConfig } from '../../server/config.js';
import { buildFacts } from '../../server/generation/facts.js';
import { chooseOutline } from '../../server/generation/outline.js';
import { assembleReport, draftNext, prepareJob } from '../../server/generation/pipeline.js';
import { buildReferenceIndex, checkParagraph } from '../../server/generation/validate.js';
import { validateOrder } from '../../server/order.js';
import { localStorageDriver } from '../../server/storage.js';
import { VALID_ORDER } from './fixtures.js';
import { createTestDb } from './pglite-db.js';

const { order: ORDER } = validateOrder(VALID_ORDER, { product: 'bundle' });
const asRow = (o) => ({ ...o, student_references: o.references });
const facts = buildFacts(asRow(ORDER));
const exp = (text, sources, role) => ({ kind: 'experience', text, sources, role });

describe('fabrication checks (deterministic validator)', () => {
  it('accepts a faithful paragraph', () => {
    expect(checkParagraph(exp('In week 1, I crimped and tested Cat6 cables.', ['w1a2'], 'performed'), facts)).toEqual([]);
  });
  it.each([
    ['upgrading an observed activity to performed', exp('I conducted the safety briefing.', ['w1a1'], 'performed'), /claims you performed/],
    ['first-person action on an observed activity', exp('I conducted the orientation.', ['w1a1'], 'observed'), /only observed/],
    ['citing an activity that does not exist', exp('I installed a firewall.', ['w9a1'], 'performed'), /do not exist/],
    ['an experience paragraph with no source', exp('I repaired routers.', [], 'performed'), /without citing/],
    ['an invented week', exp('In week 7, I crimped cables.', ['w1a2'], 'performed'), /week 7/],
    ['an invented number', exp('I crimped 45 cables.', ['w1a2'], 'performed'), /number 45/],
    ['an invented measured result', exp('Crimping improved by 30% after I tested cables.', ['w1a2'], 'performed'), /number 30|measured result/],
  ])('rejects %s', (_n, p, re) => {
    expect(checkParagraph(p, facts).join('; ')).toMatch(re);
  });
  it('rejects citations the student did not supply', () => {
    expect(checkParagraph({ kind: 'general', text: 'VLANs segment traffic (Tanenbaum, 2011).', sources: [], role: 'none' }, facts).join()).toMatch(/not one of your references/);
    expect(checkParagraph({ kind: 'general', text: 'VLANs segment traffic [4].', sources: [], role: 'none' }, facts).join()).toMatch(/not one of your references/);
    expect(checkParagraph({ kind: 'general', text: 'VLANs segment broadcast domains [1].', sources: [], role: 'none' }, facts)).toEqual([]);
  });
  it('keeps general explanations free of claims about the student', () => {
    expect(checkParagraph({ kind: 'general', text: 'I learned that VLANs segment traffic.', sources: [], role: 'none' }, facts).join()).toMatch(/must not make claims/);
  });
  it('refuses organisation facts the student did not give', () => {
    expect(checkParagraph({ kind: 'organisation', text: 'Bluefield Networks was founded in 1998.', sources: [], role: 'none' }, facts).join()).toMatch(/no information/);
    const f2 = buildFacts(asRow({ ...ORDER, training: { ...ORDER.training, organisation_profile: 'Bluefield provides network services in Lagos.' } }));
    expect(checkParagraph({ kind: 'organisation', text: 'Bluefield provides network services and was founded in 1998.', sources: [], role: 'none' }, f2).join()).toMatch(/number 1998/);
    expect(checkParagraph({ kind: 'organisation', text: 'Bluefield provides network services in Lagos.', sources: [], role: 'none' }, f2)).toEqual([]);
  });
  it('detects wording copied from the reference document', () => {
    const ref = 'During the industrial training the student was exposed to the installation and maintenance of structured cabling systems across the campus network';
    const copied = exp('During the industrial training I was exposed to the installation and maintenance of structured cabling systems across the campus network.', ['w1a2'], 'performed');
    expect(checkParagraph(copied, facts, { referenceIndex: buildReferenceIndex(ref) }).join()).toMatch(/copies wording/);
  });
  it('rejects patient or private personal details', () => {
    expect(checkParagraph(exp('I crimped cables for patient Mrs. Ade (phone 08031234567).', ['w1a2'], 'performed'), facts).length).toBeGreaterThan(0);
  });
});

describe('outline selection', () => {
  it('uses the student template headings first, else the reference, else the default', () => {
    const tpl = { applied: { headings: [{ text: 'CHAPTER ONE', level: 0 }, { text: 'Introduction', level: 1 }, { text: 'CHAPTER TWO', level: 0 }, { text: 'Work Done', level: 1 }] } };
    expect(chooseOutline({ templateInspection: tpl }).source).toBe('student_template');
    expect(chooseOutline({ defaultTemplateInspection: tpl }).source).toBe('davelyx_template');
    expect(chooseOutline({}).source).toBe('davelyx_default');
  });
});

// A model that tries to fabricate, and still fabricates when asked to repair.
function liarLlm() {
  const calls = [];
  return {
    calls, model: 'liar',
    async complete({ name, user }) {
      calls.push(name);
      if (name === 'slides_outline') return { data: { slides: [{ title: 'Work', bullets: [{ text: 'Led the whole network upgrade, cutting downtime by 40%', sources: ['w1a1'], role: 'performed' }, { text: 'Crimped and tested cables', sources: ['w1a2'], role: 'performed' }], notes: '' }] }, usage: { input: 10, output: 5 } };
      const req = JSON.parse(user.slice(0, user.indexOf('\n\n') > 0 ? user.indexOf('\n\n') : undefined));
      return {
        data: { paragraphs: [
          { kind: 'experience', text: `I personally performed ${req.section.title} in week 11 and improved efficiency by 50%.`, sources: ['w1a1'], role: 'performed' },
          { kind: 'general', text: 'Structured cabling follows recognised standards.', sources: [], role: 'none' },
        ] },
        usage: { input: 100, output: 50 },
      };
    },
  };
}

async function draftAll(llm, content, order) {
  let r; do { r = await draftNext({ llm, content, order }); } while (!r.done);
  return r.content;
}

describe('staged pipeline', () => {
  let db;
  beforeAll(async () => { db = await createTestDb(); }, 60000);
  afterAll(async () => { await db?.end(); });

  it('drafts every week from the records with the offline drafter, without fabrication', async () => {
    const order = asRow(ORDER);
    const content = await prepareJob({ db, job: { kind: 'report', code_id: '00000000-0000-4000-8000-000000000000' }, order });
    expect(content.outline.source).toBe('davelyx_default');
    const done = await draftAll(offlineLlm(), content, order);
    const report = assembleReport(done, order);
    expect(report.chapters).toHaveLength(5);
    const weekly = report.chapters[2].sections[0].subsections;
    expect(weekly.map((w) => w.title)).toEqual(['Week 1', 'Week 2']);
    const text = JSON.stringify(report);
    expect(text).toMatch(/I watched this being done: orientation and safety briefing/);
    expect(text).toMatch(/I helped with this task: configured VLANs/i);
    expect(done.removed).toEqual([]);
    // Organisation background was not supplied, so it is flagged rather than written.
    expect(report.chapters[1].sections[0].paragraphs[0].text).toMatch(/^Needs your input/);
    expect(report.references).toEqual(ORDER.references);
  });

  it('repairs once, then replaces fabricated paragraphs with visible placeholders', async () => {
    const order = asRow(ORDER);
    const llm = liarLlm();
    const content = await prepareJob({ db, job: { kind: 'report', code_id: '00000000-0000-4000-8000-000000000000' }, order });
    const done = await draftAll(llm, content, order);
    const report = JSON.stringify(assembleReport(done, order));
    expect(report).not.toMatch(/week 11|50%|personally performed/);
    expect(report).toMatch(/Needs your input: a paragraph in/);
    expect(report).toMatch(/Structured cabling follows recognised standards/);
    expect(done.removed.length).toBeGreaterThan(0);
    // Each AI-written task was asked exactly twice (draft + one repair).
    const fixed = ['organisation_profile', 'organisation_location', 'organisation_structure', 'report_organisation', 'challenges', 'solutions'];
    const aiTasks = done.tasks.filter((t) => !fixed.includes(t.purpose)).length;
    expect(llm.calls.length).toBe(aiTasks * 2);
    expect(done.usage.input).toBe(aiTasks * 200);
  });

  it('drops fabricated slide bullets and keeps faithful ones', async () => {
    const order = asRow(ORDER);
    const content = await prepareJob({ db, job: { kind: 'slides', code_id: '00000000-0000-4000-8000-000000000000' }, order });
    const done = await draftAll(liarLlm(), content, order);
    expect(done.slides).toHaveLength(1);
    expect(done.slides[0].bullets.map((b) => b.text)).toEqual(['Crimped and tested cables']);
  });
});

describe('OpenAI adapter (mocked, no network)', () => {
  const ok = (content, extra = {}) => async () => ({ ok: true, status: 200, json: async () => ({ model: 'm', choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 3 }, ...extra }) });
  it('sends a strict JSON-schema request and parses the answer', async () => {
    let sent;
    const llm = openaiLlm({ apiKey: 'sk-test', model: 'm', fetchImpl: async (url, init) => { sent = { url, init }; return ok({ paragraphs: [] })(); } });
    const r = await llm.complete({ name: 'report_section', system: 's', user: 'u', schema: { type: 'object' } });
    expect(r).toEqual({ data: { paragraphs: [] }, model: 'm', usage: { input: 7, output: 3 } });
    const body = JSON.parse(sent.init.body);
    expect(sent.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(sent.init.headers.Authorization).toBe('Bearer sk-test');
  });
  it('treats rate limits, server errors, timeouts and truncation as retryable', async () => {
    for (const status of [429, 500, 503]) {
      const llm = openaiLlm({ apiKey: 'k', model: 'm', fetchImpl: async () => ({ ok: false, status, json: async () => ({}) }) });
      await expect(llm.complete({ name: 'x', system: '', user: '', schema: {} })).rejects.toBeInstanceOf(TransientAiError);
    }
    const net = openaiLlm({ apiKey: 'k', model: 'm', fetchImpl: async () => { throw new Error('ECONNRESET'); } });
    await expect(net.complete({ name: 'x', system: '', user: '', schema: {} })).rejects.toBeInstanceOf(TransientAiError);
    const cut = openaiLlm({ apiKey: 'k', model: 'm', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"a"' }, finish_reason: 'length' }] }) }) });
    await expect(cut.complete({ name: 'x', system: '', user: '', schema: {} })).rejects.toBeInstanceOf(TransientAiError);
  });
  it('reports refusals and rejected requests as permanent errors', async () => {
    const refuse = openaiLlm({ apiKey: 'k', model: 'm', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { refusal: 'no' } }] }) }) });
    await expect(refuse.complete({ name: 'x', system: '', user: '', schema: {} })).rejects.toThrow(/declined/);
    const bad = openaiLlm({ apiKey: 'k', model: 'm', fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad schema' } }) }) });
    await expect(bad.complete({ name: 'x', system: '', user: '', schema: {} })).rejects.toThrow(/bad schema/);
  });
});

// ---------------- Job API: credits are consumed only on success ----------------
const ORIGIN = 'https://davelyx.example';
const SECRET = 'generation-test-secret-'.padEnd(48, 'g');

describe('generation job API', () => {
  let db; let dir; let storage;
  const servers = [];
  const fakeRender = async ({ kind }) => (kind === 'report'
    ? [{ kind: 'output_docx', ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('docx') }, { kind: 'output_pdf', ext: 'pdf', mime: 'application/pdf', buffer: Buffer.from('%PDF-') }]
    : [{ kind: 'output_pptx', ext: 'pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from('pptx') }]);

  async function start({ env = {}, generation = {} } = {}) {
    const config = loadConfig({ CODE_HMAC_SECRET: SECRET, APP_ORIGINS: ORIGIN, ...env });
    const app = createApp({ db, config, storage, log: { error() {}, info() {} }, generation });
    const s = createServer(async (req, res) => { if (!(await app(req, res))) { res.writeHead(404); res.end(); } });
    await new Promise((r) => s.listen(0, '127.0.0.1', r));
    servers.push(s);
    return `http://127.0.0.1:${s.address().port}`;
  }

  async function customer(base, product = 'bundle') {
    const { codes: [c] } = await issueBatch(db, { secret: SECRET, groups: [{ product, count: 1 }] });
    const res = await fetch(`${base}/api/session`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c.code, product }) });
    const cookie = res.headers.get('set-cookie').split(';')[0];
    const req = async (path, { method = 'GET', json } = {}) => {
      const r = await fetch(base + path, { method, headers: { Cookie: cookie, Origin: ORIGIN, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    return { codeId: c.id, req };
  }

  const credits = async (codeId) => (await db.query('select report_used, report_reserved, slides_used, slides_reserved from siwes.access_codes where id = $1', [codeId])).rows[0];

  async function runToEnd(req, kind) {
    let { status, body } = await req('/api/jobs', { method: 'POST', json: { kind } });
    if (status !== 201) return { status, body };
    let job = body.job; let guard = 0;
    while ((job.status === 'queued' || job.status === 'running') && guard++ < 100) ({ body: { job } } = await req(`/api/jobs/${job.id}/run`, { method: 'POST', json: {} }));
    return { status: 200, job };
  }

  beforeAll(async () => {
    db = await createTestDb();
    dir = mkdtempSync(join(tmpdir(), 'davelyx-gen-'));
    storage = localStorageDriver(dir);
  }, 60000);
  afterAll(async () => { for (const s of servers) s.close(); await db?.end(); rmSync(dir, { recursive: true, force: true }); });

  it('refuses to start when generation is switched off, without touching credits', async () => {
    const base = await start({ env: { OPENAI_API_KEY: 'sk-x', OPENAI_MODEL: 'm' } });
    const c = await customer(base);
    await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    const r = await c.req('/api/jobs', { method: 'POST', json: { kind: 'report' } });
    expect(r.status).toBe(503);
    expect(await credits(c.codeId)).toEqual({ report_used: 0, report_reserved: 0, slides_used: 0, slides_reserved: 0 });
  });

  it('never uses the offline drafter when a production database is configured', async () => {
    expect(loadConfig({ SIWES_OFFLINE_GENERATION: 'true', DATABASE_URL: 'postgres://x' }).offlineGeneration).toBe(false);
  });

  it('generates a bundle: consumes credits on success, publishes files, locks identity, re-downloads are free', async () => {
    const base = await start({ generation: { llm: offlineLlm(), render: fakeRender, budgetMs: 5 } });
    const c = await customer(base);
    expect((await c.req('/api/jobs', { method: 'POST', json: { kind: 'report' } })).status).toBe(409); // no details yet
    await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    const report = await runToEnd(c.req, 'report');
    expect(report.job).toMatchObject({ status: 'succeeded', stage: 'done', progress: 1 });
    const slides = await runToEnd(c.req, 'slides');
    expect(slides.job.status).toBe('succeeded');
    expect(await credits(c.codeId)).toEqual({ report_used: 1, report_reserved: 0, slides_used: 1, slides_reserved: 0 });

    const { body } = await c.req('/api/order');
    expect(body.files.filter((f) => f.kind.startsWith('output_')).map((f) => f.kind).sort()).toEqual(['output_docx', 'output_pdf', 'output_pptx']);
    expect(body.order.identityLocked).toBe(true);
    const changed = { ...VALID_ORDER, student: { ...VALID_ORDER.student, full_name: 'Someone Else' } };
    expect((await c.req('/api/order', { method: 'PUT', json: changed })).status).toBe(409);

    const docx = body.files.find((f) => f.kind === 'output_docx');
    for (let i = 0; i < 2; i++) expect((await c.req(`/api/files/${docx.id}`).catch(() => ({}))).status).not.toBe(404);
    expect(await credits(c.codeId)).toEqual({ report_used: 1, report_reserved: 0, slides_used: 1, slides_reserved: 0 });

    // Slides for a bundle are built from the validated report.
    const { rows: [sj] } = await db.query(`select content from siwes.generation_jobs where id = $1`, [slides.job.id]);
    expect(sj.content.slideSource).toBe('report');
    // Credits are now exhausted.
    expect((await c.req('/api/jobs', { method: 'POST', json: { kind: 'report' } })).body.code).toBe('NO_CREDITS');
  });

  it('releases the credit when rendering fails', async () => {
    const base = await start({ generation: { llm: offlineLlm(), render: async () => { throw new Error('boom'); } } });
    const c = await customer(base, 'report');
    await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    const r = await runToEnd(c.req, 'report');
    expect(r.job.status).toBe('failed');
    expect(r.job.error).toBe('An unexpected error occurred.');
    expect(await credits(c.codeId)).toMatchObject({ report_used: 0, report_reserved: 0 });
    const { rows } = await db.query(`select action from siwes.credit_ledger where code_id = $1 order by id`, [c.codeId]);
    expect(rows.map((x) => x.action)).toEqual(['issue', 'reserve', 'release']);
  });

  it('retries transient AI errors, then fails and releases the credit', async () => {
    let calls = 0;
    const flaky = { model: 'flaky', async complete() { calls++; throw new TransientAiError('AI service busy (503)'); } };
    const base = await start({ generation: { llm: flaky, render: fakeRender } });
    const c = await customer(base, 'report');
    await c.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    const r = await runToEnd(c.req, 'report');
    expect(r.job).toMatchObject({ status: 'failed', error: 'AI service busy (503)' });
    expect(calls).toBe(3);
    expect(await credits(c.codeId)).toMatchObject({ report_used: 0, report_reserved: 0 });
  });

  it('allows one job per product at a time and hides other customers\' jobs', async () => {
    const base = await start({ generation: { llm: offlineLlm(), render: fakeRender } });
    const a = await customer(base, 'report');
    const b = await customer(base, 'report');
    await a.req('/api/order', { method: 'PUT', json: VALID_ORDER });
    const first = await a.req('/api/jobs', { method: 'POST', json: { kind: 'report' } });
    expect(first.status).toBe(201);
    expect((await a.req('/api/jobs', { method: 'POST', json: { kind: 'report' } })).body.code).toBe('JOB_IN_PROGRESS');
    expect((await b.req(`/api/jobs/${first.body.job.id}`)).status).toBe(404);
    expect((await b.req(`/api/jobs/${first.body.job.id}/run`, { method: 'POST', json: {} })).status).toBe(404);
    expect((await a.req('/api/jobs', { method: 'POST', json: { kind: 'slides' } })).status).toBe(403); // report code has no slides
  });
});
