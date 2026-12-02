// Generation job routes. A job is created (credit reserved), then advanced by repeated short
// POST /api/jobs/:id/run requests, so no request runs longer than a serverless time limit.
// Success consumes the credit in the same transaction that publishes the output files;
// any permanent failure releases it. Re-downloading finished files never touches credits.
import { createHash, randomUUID } from 'node:crypto';
import { finishJob, reserveCredit } from './access.js';
import { estimateCost, offlineLlm, openaiLlm } from './ai/llm.js';
import { loadOrder } from './customer-routes.js';
import { AppError } from './errors.js';
import { safeFilename } from './files.js';
import { assembleReport, draftNext, isTransient, MAX_ATTEMPTS, prepareJob } from './generation/pipeline.js';
import { assertSameOrigin, readJson, send } from './http.js';
import { pptxSlidesText, reportStyleGuide, slidesStyleGuide } from './generation/style.js';
import { extractText } from './inspect.js';

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const RUN_LOCK = '2 minutes';
const LEASE = '15 minutes';

/** Which drafter may run here. Never silently falls back from OpenAI to anything else. */
export function llmFor({ config, fetchImpl, llm }) {
  if (llm) return llm; // injected (tests)
  if (config.generationEnabled && config.openaiApiKey && config.openaiModel) {
    return openaiLlm({ apiKey: config.openaiApiKey, model: config.openaiModel, fetchImpl });
  }
  if (config.offlineGeneration && !config.databaseUrl) return offlineLlm();
  return null;
}

export function jobView(j) {
  return { id: j.id, kind: j.kind, status: j.status, stage: j.stage, progress: Number(j.progress || 0), error: j.error || null, createdAt: j.created_at, finishedAt: j.finished_at };
}

async function getJob(db, id, codeId) {
  const { rows: [j] } = await db.query('select * from siwes.generation_jobs where id = $1 and code_id = $2', [id, codeId]);
  if (!j) throw new AppError(404, 'JOB_NOT_FOUND', 'Job not found.');
  return j;
}

/** A file this job may read: the customer's own upload or an administrator example. */
async function jobFile({ db, storage }, fileId, codeId) {
  if (!fileId) return null;
  const { rows: [f] } = await db.query(
    `select storage_key, filename from siwes.files where id = $1 and deleted_at is null and (owner = 'admin' or code_id = $2)`, [fileId, codeId]);
  if (!f) return null;
  return { buffer: await storage.get(f.storage_key), ext: f.filename.split('.').pop().toLowerCase() };
}

async function fileText(ctx, fileId, codeId, maxChars) {
  try {
    const f = await jobFile(ctx, fileId, codeId);
    if (!f) return '';
    if (f.ext === 'pptx') return (await pptxSlidesText(f.buffer)).map((s) => [s.title, ...s.bullets].join('\n')).join('\n').slice(0, maxChars);
    if (!['docx', 'txt'].includes(f.ext)) return '';
    return (await extractText(f.buffer, f.ext)).slice(0, maxChars);
  } catch { return ''; }
}

/** Text from the student's own instruction and supporting documents (computed once per job). */
async function studentMaterialFor(ctx, job, content) {
  const material = { instructions: '', supporting: '' };
  for (const f of content.studentFiles || []) {
    const text = await fileText(ctx, f.id, job.code_id, 12000);
    if (!text) continue;
    if (f.kind === 'student_instructions') material.instructions += `${text}\n`;
    else material.supporting += `${text}\n`;
  }
  material.instructions = material.instructions.slice(0, 6000);
  material.supporting = material.supporting.slice(0, 12000);
  return material;
}

/** Style guidance from the administrator's instructions and example document (computed once per job). */
async function styleNotesFor(ctx, job, content) {
  const parts = [];
  const instructions = await fileText(ctx, content.instructionsFileId, job.code_id, 4000);
  if (instructions) parts.push(`WRITING INSTRUCTIONS FROM DAVELYX:\n${instructions}`);
  if (content.kind === 'report') {
    const guide = reportStyleGuide(await fileText(ctx, content.referenceFileId, job.code_id, 200000), content.reference);
    if (guide) parts.push(guide);
  } else if (content.referenceFileId) {
    try {
      const f = await jobFile(ctx, content.referenceFileId, job.code_id);
      if (f?.ext === 'pptx') parts.push(slidesStyleGuide(await pptxSlidesText(f.buffer)));
    } catch { /* an unreadable example only loses style guidance */ }
  }
  return parts.filter(Boolean).join('\n\n').slice(0, 9000);
}

const OUTPUT_NAME = { output_docx: 'SIWES Report', output_pdf: 'SIWES Report', output_pptx: 'SIWES Presentation' };

/** Store rendered files, then in ONE transaction publish them, lock identity and consume the credit. */
async function publish({ db, storage, config }, job, outputs, content, cost) {
  const order = await loadOrder(db, job.code_id);
  const stored = [];
  try {
    for (const o of outputs) {
      const id = randomUUID();
      const key = `customers/${job.code_id}/out-${id}.${o.ext}`;
      await storage.put(key, o.buffer, o.mime);
      stored.push({ ...o, id, key, sha256: createHash('sha256').update(o.buffer).digest('hex') });
    }
    const who = order?.student?.full_name || 'Student';
    await db.tx(async (t) => {
      const kinds = stored.map((s) => s.kind);
      await t.query(`update siwes.files set active = false where code_id = $1 and kind = any($2::text[]) and active`, [job.code_id, kinds]);
      for (const s of stored) {
        await t.query(
          `insert into siwes.files (id, code_id, job_id, owner, kind, filename, mime, size_bytes, sha256, storage_key, delete_after)
           values ($1, $2, $3, 'system', $4, $5, $6, $7, $8, $9, now() + make_interval(days => $10))`,
          [s.id, job.code_id, job.id, s.kind, safeFilename(`${OUTPUT_NAME[s.kind]} - ${who}`, s.ext), s.mime, s.buffer.length, s.sha256, s.key, config.retentionDays || 30]);
      }
      await t.query('update siwes.orders set identity_locked_at = coalesce(identity_locked_at, now()) where code_id = $1', [job.code_id]);
      await t.query(
        `update siwes.generation_jobs set content = $2, validation = $3, input_tokens = $4, output_tokens = $5, cost_usd = $6,
           progress = 1, run_lock_until = null where id = $1`,
        [job.id, JSON.stringify(content), JSON.stringify(summary(content)), content.usage.input, content.usage.output, cost]);
      const { rows: [r] } = await t.query('select siwes.finish_job($1, true, null) as state', [job.id]);
      if (r.state !== 'consumed') throw new AppError(409, 'JOB_FINISHED', 'This job has already finished.');
    });
  } catch (error) {
    for (const s of stored) await storage.remove(s.key).catch(() => {});
    throw error;
  }
}

function summary(content) {
  const paragraphs = content.report
    ? [...content.report.abstract, ...content.report.chapters.flatMap((c) => c.sections.flatMap((s) => [...s.paragraphs, ...(s.subsections || []).flatMap((x) => x.paragraphs)]))]
    : (content.slides || []).flatMap((s) => s.bullets);
  return {
    placeholders: paragraphs.filter((p) => p.kind === 'placeholder').length,
    removed: content.removed.length,
    readabilityWarnings: content.styleWarnings || 0,
    removedReasons: content.removed.slice(0, 50),
    outlineSource: content.outline?.source || content.slideSource || null,
    formatSource: content.formatting?.source || 'davelyx_default',
    formatNotes: content.formatNotes || [],
  };
}

async function fail(db, job, message) {
  await db.query('update siwes.generation_jobs set run_lock_until = null where id = $1', [job.id]);
  await finishJob(db, job.id, false, message);
}

async function step(ctx, job) {
  const { db, config, log } = ctx;
  const order = await loadOrder(db, job.code_id);
  if (!order) throw new AppError(409, 'NO_ORDER', 'Your details are missing. Please complete them first.');
  let content = job.content;
  if (!content) {
    content = await prepareJob({ db, job, order });
    await db.query(`update siwes.generation_jobs set content = $2, stage = 'plan', progress = 0.1, updated_at = now() where id = $1`, [job.id, JSON.stringify(content)]);
    return;
  }
  const draftingDone = content.kind === 'report' ? content.cursor >= content.tasks.length : Boolean(content.slides);
  if (!draftingDone) {
    const llm = llmFor(ctx);
    if (!llm) throw new AppError(503, 'GENERATION_DISABLED', 'Generation is not switched on yet.');
    if (content.material === undefined) content.material = await studentMaterialFor(ctx, job, content);
    if (content.styleNotes === undefined) content.styleNotes = await styleNotesFor(ctx, job, content);
    const referenceText = await fileText(ctx, content.referenceFileId, job.code_id, 200000);
    const result = await draftNext({ llm, content, order, styleNotes: content.styleNotes, referenceText, budgetMs: ctx.budgetMs ?? 40000 });
    const stage = result.done ? 'validate' : `draft:${result.stageLabel || ''}`.slice(0, 120);
    await db.query(`update siwes.generation_jobs set content = $2, stage = $3, progress = $4, model = $5, attempts = 0, updated_at = now() where id = $1`,
      [job.id, JSON.stringify(result.content), stage, result.progress, llm.model || null]);
    return;
  }
  // Drafting complete: assemble and render (no AI).
  if (content.kind === 'report' && !content.report) content.report = assembleReport(content, order);
  await db.query(`update siwes.generation_jobs set stage = 'render', progress = 0.85, updated_at = now() where id = $1`, [job.id]);
  const render = ctx.render || (await import('./render/index.js')).renderOutputs;
  const templateFile = content.formatting?.fileId ? await jobFile(ctx, content.formatting.fileId, job.code_id).catch(() => null) : null;
  const rendered = await render({ content, order, kind: content.kind, formatting: content.formatting, templateBuffer: templateFile?.buffer || null });
  const outputs = Array.isArray(rendered) ? rendered : rendered.files;
  content.formatNotes = Array.isArray(rendered) ? [] : rendered.notes || [];
  const cost = estimateCost(content.usage, config.aiPrices);
  await publish(ctx, job, outputs, content, cost);
  log.info?.(`job ${job.id} finished: ${content.kind}, tokens ${content.usage.input}/${content.usage.output}, est. $${cost}`);
}

export function jobRoutes({ llm, render, budgetMs } = {}) {
  return [
    ['POST', '/api/jobs', async (req, res, _m, _url, ctx) => {
      const { db, config, customer } = ctx;
      assertSameOrigin(req, config.allowedOrigins);
      const s = await customer(req);
      const body = await readJson(req, 1024);
      const kind = body.kind;
      if (!['report', 'slides'].includes(kind)) throw new AppError(400, 'BAD_KIND', 'Choose a report or slides.');
      if (!llmFor({ ...ctx, llm })) throw new AppError(503, 'GENERATION_DISABLED', 'Document generation is not switched on yet. Your credit has not been used.');
      const order = await loadOrder(db, s.codeId);
      if (!order?.consent_at) throw new AppError(409, 'NO_ORDER', 'Complete and confirm your details before generating.');
      if (!(order.weeks || []).some((w) => (w.activities || []).length)) throw new AppError(422, 'NO_ACTIVITIES', 'Add your weekly activities before generating.');
      const jobId = await reserveCredit(db, s.codeId, kind);
      send(res, 201, { job: jobView(await getJob(db, jobId, s.codeId)) });
    }],

    ['GET', new RegExp(`^/api/jobs/${UUID}$`), async (req, res, m, _url, { db, customer }) => {
      const s = await customer(req);
      send(res, 200, { job: jobView(await getJob(db, m[1], s.codeId)) });
    }],

    ['POST', new RegExp(`^/api/jobs/${UUID}/run$`), async (req, res, m, _url, ctx) => {
      const { db, config, customer, log } = ctx;
      assertSameOrigin(req, config.allowedOrigins);
      const s = await customer(req);
      await getJob(db, m[1], s.codeId); // ownership check (404 otherwise)
      // Take the run lock and extend the credit lease; a second tab simply gets the current state.
      const { rows: [job] } = await db.query(
        `update siwes.generation_jobs set run_lock_until = now() + interval '${RUN_LOCK}', status = 'running',
           lease_until = greatest(lease_until, now() + interval '${LEASE}'), updated_at = now()
         where id = $1 and code_id = $2 and credit_state = 'reserved' and (run_lock_until is null or run_lock_until < now())
         returning *`, [m[1], s.codeId]);
      if (!job) return send(res, 200, { job: jobView(await getJob(db, m[1], s.codeId)) });
      const stepCtx = { ...ctx, llm, render, budgetMs };
      try {
        await step(stepCtx, job);
        await db.query('update siwes.generation_jobs set run_lock_until = null where id = $1 and credit_state = $2', [job.id, 'reserved']);
      } catch (error) {
        if (isTransient(error) && job.attempts + 1 < MAX_ATTEMPTS) {
          await db.query('update siwes.generation_jobs set attempts = attempts + 1, run_lock_until = null, updated_at = now() where id = $1', [job.id]);
          log.info?.(`job ${job.id}: transient error, will retry (${error.message})`);
        } else {
          if (!(error instanceof AppError) && !isTransient(error)) log.error?.(error);
          await fail(db, job, error instanceof AppError || isTransient(error) ? error.message : 'An unexpected error occurred.');
        }
      }
      send(res, 200, { job: jobView(await getJob(db, job.id, s.codeId)) });
    }],
  ];
}
