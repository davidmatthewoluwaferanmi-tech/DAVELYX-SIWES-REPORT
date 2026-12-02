// Staged generation. Each call to runJobStep advances a job by a bounded amount of work, persists
// its state, and returns. Content generation (AI + validation) is separate from formatting (render).
import { TransientAiError } from '../ai/llm.js';
import { AppError } from '../errors.js';
import { buildFacts, factsForPrompt, ROLE_STRENGTH } from './facts.js';
import { activitiesForSection, chooseOutline } from './outline.js';
import { SECTION_SCHEMA, sectionRequest, SLIDES_RULES, SLIDES_SCHEMA, SYSTEM_RULES } from './prompts.js';
import { exampleNames } from './style.js';
import { buildReferenceIndex, checkParagraph, quarantine, validateSection } from './validate.js';

const MAX_ATTEMPTS = 3;

async function latestFile(db, where, params) {
  const { rows: [f] } = await db.query(`select * from siwes.files where ${where} and active and deleted_at is null order by created_at desc limit 1`, params);
  return f || null;
}

/** Build the list of writing tasks for a report: one per section, one per week, plus the abstract. */
function planReport(outline, facts) {
  const tasks = [];
  outline.chapters.forEach((ch, ci) => ch.sections.forEach((s, si) => {
    if (s.purpose === 'weeks') {
      for (const week of facts.weeks) tasks.push({ ci, si, week, title: `Week ${week}`, purpose: 'week' });
    } else tasks.push({ ci, si, title: s.title, purpose: s.purpose });
  }));
  tasks.push({ ci: -1, si: 0, title: 'Abstract', purpose: 'abstract' });
  return tasks;
}

function taskActivities(task, facts) {
  if (task.purpose === 'week') return facts.activities.filter((a) => a.week === task.week);
  if (task.purpose === 'abstract' || task.purpose === 'conclusion' || task.purpose === 'recommendations') return facts.activities;
  return activitiesForSection({ purpose: task.purpose }, facts);
}

// Sections that need no AI because the student gave nothing to write from.
function deterministicSection(task, facts) {
  if (task.purpose === 'organisation_profile' && !String(facts.training.organisation_profile || '').trim()) {
    return [{ kind: 'placeholder', text: `Needs your input: add a short background of ${facts.training.organisation} (what it does, when it was established, its main services). This was left blank because you did not provide it.`, sources: [], role: 'none' }];
  }
  if (task.purpose === 'organisation_structure') {
    return [{ kind: 'placeholder', text: `Needs your input: insert the organisational structure (organogram) of ${facts.training.organisation} as provided by the organisation. It has not been drawn for you so that it is accurate.`, sources: [], role: 'none' }];
  }
  return null;
}

async function draftTask({ llm, task, facts, chapterTitle, styleNotes, referenceIndex, names, usage }) {
  const fixed = deterministicSection(task, facts);
  if (fixed) return { paragraphs: fixed, removed: [] };
  const activities = taskActivities(task, facts);
  if (task.purpose === 'week' && !activities.length) return { paragraphs: [], removed: [] };
  const user = sectionRequest({ facts, factsForPrompt, chapter: chapterTitle, section: { title: task.title, purpose: task.purpose }, activities, styleNotes });
  const first = await llm.complete({ name: 'report_section', system: SYSTEM_RULES, user, schema: SECTION_SCHEMA });
  usage.input += first.usage.input; usage.output += first.usage.output;
  let result = validateSection(first.data.paragraphs, facts, { referenceIndex, exampleNames: names });
  if (result.issues.length) {
    // One repair attempt with the exact problems listed.
    const repairUser = `${user}\n\nYOUR PREVIOUS ANSWER HAD THESE PROBLEMS. Fix them, removing anything unsupported:\n${result.issues.map((i) => `- paragraph ${i.index + 1}: ${i.problems.join('; ')}`).join('\n')}\nPrevious answer: ${JSON.stringify(first.data)}`;
    const second = await llm.complete({ name: 'report_section', system: SYSTEM_RULES, user: repairUser, schema: SECTION_SCHEMA });
    usage.input += second.usage.input; usage.output += second.usage.output;
    result = validateSection(second.data.paragraphs, facts, { referenceIndex, exampleNames: names });
  }
  return quarantine(result.paragraphs, task.title);
}

function slideSourcesFromReport(reportContent) {
  // Bundle: slides are built from the report's already-validated paragraphs, so both agree.
  return reportContent.chapters.map((ch) => ({
    title: ch.title.replace(/^chapter\s+\w+\s*[:.-]?\s*/i, ''),
    activities: ch.sections.flatMap((s) => s.paragraphs).filter((p) => p.kind === 'experience').flatMap((p) => p.sources),
  }));
}

/**
 * Visual formatting source: the student's own template if it can be applied, otherwise the
 * administrator's example document, otherwise the built-in DAVELYX design. PDF templates cannot
 * be applied automatically, so they fall through and are reported in `notes`.
 */
export function chooseFormatting(kind, { student, example }) {
  const wanted = kind === 'report' ? 'docx' : 'pptx';
  const notes = [];
  if (student?.inspection?.format === wanted) {
    return { source: 'student_template', fileId: student.id, filename: student.filename, applied: student.inspection.applied, unsupported: student.inspection.unsupported || [], notes };
  }
  if (student) notes.push(`Your ${student.filename} could not be applied automatically (only .${wanted} templates can), so ${example ? 'the DAVELYX example format' : 'the DAVELYX standard format'} was used.`);
  if (example?.inspection?.format === wanted) {
    return { source: 'example_document', fileId: example.id, applied: example.inspection.applied, unsupported: [], notes };
  }
  return { source: 'davelyx_default', fileId: null, applied: {}, unsupported: [], notes };
}

/** Prepare job content: facts, outline/tasks, formatting inputs. No AI calls. */
export async function prepareJob({ db, job, order }) {
  const facts = buildFacts(order);
  if (!facts.activities.length) throw new AppError(422, 'NO_ACTIVITIES', 'Add your weekly activities before generating.');
  const reportTemplate = await latestFile(db, `code_id = $1 and kind = 'report_template'`, [job.code_id]);
  const slidesTemplate = await latestFile(db, `code_id = $1 and kind = 'slides_template'`, [job.code_id]);
  const referenceReport = await latestFile(db, `owner = 'admin' and kind = 'reference_report'`, []);
  const referenceSlides = await latestFile(db, `owner = 'admin' and kind = 'reference_slides'`, []);
  const instructions = await latestFile(db, `owner = 'admin' and kind = 'reference_instructions'`, []);
  const base = {
    kind: job.kind,
    template: job.kind === 'report' ? (reportTemplate ? { filename: reportTemplate.filename, ...reportTemplate.inspection } : null) : (slidesTemplate ? { filename: slidesTemplate.filename, ...slidesTemplate.inspection } : null),
    reference: job.kind === 'report' ? referenceReport?.inspection || null : referenceSlides?.inspection || null,
    instructionsFileId: instructions?.id || null,
    referenceFileId: (job.kind === 'report' ? referenceReport?.id : referenceSlides?.id) || null,
    formatting: chooseFormatting(job.kind, { student: job.kind === 'report' ? reportTemplate : slidesTemplate, example: job.kind === 'report' ? referenceReport : referenceSlides }),
    usage: { input: 0, output: 0 },
    removed: [],
  };
  if (job.kind === 'report') {
    const outline = chooseOutline({ templateInspection: reportTemplate?.inspection?.format === 'docx' ? reportTemplate.inspection : null, referenceInspection: referenceReport?.inspection });
    return { ...base, outline, tasks: planReport(outline, facts), drafted: {}, cursor: 0 };
  }
  const { rows: [report] } = await db.query(
    `select content from siwes.generation_jobs where code_id = $1 and kind = 'report' and status = 'succeeded' and content is not null order by finished_at desc limit 1`, [job.code_id]);
  return { ...base, slideSource: report?.content?.report ? 'report' : 'records', reportContent: report?.content?.report || null, drafted: {}, cursor: 0 };
}

/** Run AI drafting for the next task(s). Returns updated content and whether drafting is complete. */
export async function draftNext({ llm, content, order, budgetMs = 40000, styleNotes = '', referenceText = '' }) {
  const facts = buildFacts(order);
  const referenceIndex = buildReferenceIndex(referenceText);
  const names = exampleNames(referenceText, facts.sourceText);
  const started = Date.now();
  if (content.kind === 'slides') {
    const groups = content.reportContent ? slideSourcesFromReport(content.reportContent).map((g) => ({ title: g.title, activities: [...new Set(g.activities)].map((id) => facts.byId[id]).filter(Boolean) }))
      : facts.weeks.map((w) => ({ title: `Week ${w}`, activities: facts.activities.filter((a) => a.week === w) }));
    const user = JSON.stringify({ facts: factsForPrompt(facts), sections: groups.filter((g) => g.activities.length).map((g) => ({ title: g.title, activities: g.activities.map((a) => ({ id: a.id, week: a.week, role: a.role, text: a.text })) })), style_notes: styleNotes });
    const res = await llm.complete({ name: 'slides_outline', system: SLIDES_RULES, user, schema: SLIDES_SCHEMA });
    content.usage.input += res.usage.input; content.usage.output += res.usage.output;
    content.slides = (res.data.slides || []).slice(0, 20).map((s) => {
      const bullets = (s.bullets || []).slice(0, 6).map((b) => ({ ...b, kind: 'experience', problems: checkParagraph({ ...b, kind: 'experience' }, facts, { referenceIndex, exampleNames: names }) }));
      const kept = bullets.filter((b) => !b.problems.length).map(({ problems: _p, kind: _k, ...b }) => b);
      for (const b of bullets.filter((x) => x.problems.length)) content.removed.push({ section: s.title, problems: b.problems });
      return { title: String(s.title).slice(0, 90), bullets: kept, notes: String(s.notes || '').slice(0, 800) };
    }).filter((s) => s.bullets.length);
    content.cursor = 1;
    return { content, done: true, progress: 0.8 };
  }

  while (content.cursor < content.tasks.length && Date.now() - started < budgetMs) {
    const task = content.tasks[content.cursor];
    const chapterTitle = task.ci >= 0 ? content.outline.chapters[task.ci].title : 'Preliminary pages';
    const { paragraphs, removed } = await draftTask({ llm, task, facts, chapterTitle, styleNotes, referenceIndex, names, usage: content.usage });
    content.drafted[content.cursor] = paragraphs;
    content.removed.push(...removed);
    content.cursor += 1;
  }
  const done = content.cursor >= content.tasks.length;
  return { content, done, progress: 0.1 + 0.7 * (content.cursor / content.tasks.length), stageLabel: done ? null : content.tasks[content.cursor]?.title };
}

/** Assemble the final document model from drafted content (no AI). */
export function assembleReport(content, order) {
  const facts = buildFacts(order);
  const chapters = content.outline.chapters.map((ch, ci) => ({
    title: ch.title,
    sections: ch.sections.map((s, si) => {
      const idx = content.tasks.map((t, i) => [t, i]).filter(([t]) => t.ci === ci && t.si === si);
      if (s.purpose === 'weeks') {
        return { title: s.title, subsections: idx.map(([t, i]) => ({ title: `Week ${t.week}${facts.activities.find((a) => a.week === t.week)?.dates ? ` (${facts.activities.find((a) => a.week === t.week).dates})` : ''}`, paragraphs: content.drafted[i] || [] })), paragraphs: [] };
      }
      return { title: s.title, paragraphs: idx.flatMap(([, i]) => content.drafted[i] || []) };
    }),
  }));
  const abstractIdx = content.tasks.findIndex((t) => t.purpose === 'abstract');
  return {
    abstract: content.drafted[abstractIdx] || [],
    chapters,
    references: facts.references.map((r) => r.text),
    logbook: facts.weeks.map((w) => ({ week: w, rows: facts.activities.filter((a) => a.week === w).map((a) => ({ text: a.text, role: a.role, dates: a.dates })) })),
    outlineSource: content.outline.source,
  };
}

export function isTransient(error) { return error instanceof TransientAiError; }
export { MAX_ATTEMPTS, ROLE_STRENGTH };
