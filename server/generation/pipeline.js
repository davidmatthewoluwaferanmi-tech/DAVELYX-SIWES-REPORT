// Staged generation. Each call to draftNext advances a job by a bounded amount of work; jobs.js
// persists the state between requests. Content generation (AI + validation) is separate from
// formatting (render/).
import { TransientAiError } from '../ai/llm.js';
import { AppError } from '../errors.js';
import { buildFacts, factsForPrompt, ROLE_STRENGTH } from './facts.js';
import { activitiesForSection, chooseOutline } from './outline.js';
import { SECTION_SCHEMA, sectionRequest, SLIDES_RULES, SLIDES_SCHEMA, SYSTEM_RULES } from './prompts.js';
import { exampleNames } from './style.js';
import { buildReferenceIndex, checkParagraph, plainEnglishIssues, quarantine, validateSection } from './validate.js';

const MAX_ATTEMPTS = 3;
const NUMBER_WORDS = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];

async function latestFile(db, where, params) {
  const { rows: [f] } = await db.query(`select * from siwes.files where ${where} and active and deleted_at is null order by created_at desc limit 1`, params);
  return f || null;
}

/** Writing tasks for a report: one per section, one per week, plus the executive summary. */
function planReport(outline, facts) {
  const tasks = [];
  outline.chapters.forEach((ch, ci) => ch.sections.forEach((s, si) => {
    if (s.purpose === 'weeks') {
      for (const week of facts.weeks) tasks.push({ ci, si, week, title: `Week ${week}`, purpose: 'week', guide: s.guide });
    } else tasks.push({ ci, si, title: s.title, purpose: s.purpose, guide: s.guide });
  }));
  tasks.push({ ci: -1, si: 0, title: 'Executive Summary', purpose: 'abstract' });
  return tasks;
}

function taskActivities(task, facts) {
  if (task.purpose === 'week') return facts.activities.filter((a) => a.week === task.week);
  if (['abstract', 'conclusion', 'recommendations', 'summary'].includes(task.purpose)) return facts.activities;
  return activitiesForSection({ purpose: task.purpose }, facts);
}

const placeholder = (text) => ({ kind: 'placeholder', text: `Needs your input: ${text}`, sources: [], role: 'none' });
const chapterName = (title) => title.replace(/^chapter\s+\w+\s*[:.\-–]?\s*/i, '').toLowerCase();

// Sections written without AI: either fully determined by the facts, or flagged because the
// student gave nothing to write from.
function deterministicSection(task, facts, outline) {
  const t = facts.training;
  const empty = (k) => !String(t[k] || '').trim();
  switch (task.purpose) {
    case 'organisation_profile':
      return empty('organisation_profile') ? [placeholder(`add a short background of ${t.organisation}: what it does, when it started and its main services. It was left blank because you did not provide it.`)] : null;
    case 'organisation_location':
      if (!empty('organisation_profile')) return null;
      return [
        { kind: 'organisation', text: `${t.organisation} is located at ${t.location}.${t.sector ? ` It works in the ${t.sector} sector.` : ''}`, sources: [], role: 'none', fixed: true },
        placeholder(`describe the main business or services of ${t.organisation}.`),
      ];
    case 'organisation_structure':
      return [placeholder(`insert the organisational structure (organogram) of ${t.organisation} as provided by the organisation. It has not been drawn for you so that it is accurate.`)];
    case 'report_organisation':
      return [{
        kind: 'general', fixed: true, sources: [], role: 'none',
        text: `This report has ${outline.chapters.length} chapters. ${outline.chapters.map((c, i) => `Chapter ${NUMBER_WORDS[i] || i + 1} covers ${chapterName(c.title)}.`).join(' ')}`,
      }];
    case 'challenges':
      return empty('challenges') ? [placeholder('describe the real challenges you faced during your training (for example, getting to work, learning new equipment, or the amount of work). We did not make any up.')] : null;
    case 'solutions':
      return empty('solutions') ? [placeholder('explain what you did to handle each challenge.')] : null;
    case 'contribution':
      if (empty('contribution') && !facts.activities.some((a) => ['performed', 'assisted'].includes(a.role))) {
        return [placeholder('describe any work you did that helped the organisation.')];
      }
      return null;
    default:
      return null;
  }
}

async function draftTask({ llm, task, facts, outline, chapterTitle, styleNotes, referenceIndex, names, usage }) {
  const fixed = deterministicSection(task, facts, outline);
  if (fixed) return { paragraphs: fixed.map(({ fixed: _f, ...p }) => p), removed: [], styleWarnings: 0 };
  const activities = taskActivities(task, facts);
  if (task.purpose === 'week' && !activities.length) return { paragraphs: [], removed: [], styleWarnings: 0 };
  const user = sectionRequest({ facts, factsForPrompt, chapter: chapterTitle, section: { title: task.title, purpose: task.purpose, guide: task.guide }, activities, styleNotes });
  const first = await llm.complete({ name: 'report_section', system: SYSTEM_RULES, user, schema: SECTION_SCHEMA });
  usage.input += first.usage.input; usage.output += first.usage.output;
  const opts = { referenceIndex, exampleNames: names };
  let result = validateSection(first.data.paragraphs, facts, opts);
  if (result.issues.length || result.styleIssues.length) {
    // One repair attempt listing the exact accuracy and readability problems.
    const list = [...result.issues, ...result.styleIssues].map((i) => `- paragraph ${i.index + 1}: ${i.problems.join('; ')}`).join('\n');
    const repairUser = `${user}\n\nYOUR PREVIOUS ANSWER HAD THESE PROBLEMS. Fix them: remove anything unsupported and rewrite in short, simple sentences with everyday words:\n${list}\nPrevious answer: ${JSON.stringify(first.data)}`;
    const second = await llm.complete({ name: 'report_section', system: SYSTEM_RULES, user: repairUser, schema: SECTION_SCHEMA });
    usage.input += second.usage.input; usage.output += second.usage.output;
    result = validateSection(second.data.paragraphs, facts, opts);
  }
  return { ...quarantine(result.paragraphs, task.title), styleWarnings: result.styleIssues.length };
}

// Bundle: slides are built from the report's already-validated paragraphs, so both agree.
// One slide per week (or per group of weeks for long placements), then skills and lessons.
export function slideSourcesFromReport(reportContent) {
  const cited = (paragraphs) => [...new Set(paragraphs.filter((p) => p.kind === 'experience').flatMap((p) => p.sources))];
  const sections = reportContent.chapters.flatMap((ch) => ch.sections);
  const weekly = sections.find((s) => s.subsections)?.subsections || [];
  const size = weekly.length > 12 ? 4 : weekly.length > 6 ? 2 : 1;
  const groups = [];
  for (let i = 0; i < weekly.length; i += size) {
    const chunk = weekly.slice(i, i + size);
    const ws = chunk.map((c) => c.week);
    groups.push({ title: ws.length > 1 ? `Weeks ${ws[0]}–${ws[ws.length - 1]}` : `Week ${ws[0]}`, activities: cited(chunk.flatMap((c) => c.paragraphs)) });
  }
  for (const [purpose, title] of [['skills', 'Skills I gained'], ['lessons', 'What I learned']]) {
    const sec = sections.find((s) => s.purpose === purpose);
    if (sec) groups.push({ title, activities: cited(sec.paragraphs) });
  }
  return groups.filter((g) => g.activities.length);
}

/**
 * Visual formatting source. Reports: the student's own DOCX format if uploaded, otherwise the
 * fixed DAVELYX default (A4, Times New Roman 12 pt, 1.5 spacing, 1-inch margins). Slides: the
 * student's PPTX, otherwise the administrator's example deck's theme, otherwise DAVELYX.
 * PDF report formats cannot be applied automatically and are reported in `notes`.
 */
export function chooseFormatting(kind, { student, example }) {
  const wanted = kind === 'report' ? 'docx' : 'pptx';
  const notes = [];
  if (student?.inspection?.format === wanted) {
    return { source: 'student_template', fileId: student.id, filename: student.filename, applied: student.inspection.applied, unsupported: student.inspection.unsupported || [], notes };
  }
  if (student) notes.push(`Your school format "${student.filename}" could not be applied automatically (only .${wanted} files can be), so the DAVELYX default format was used. Its headings were not read.`);
  if (kind === 'slides' && example?.inspection?.format === 'pptx') {
    return { source: 'example_document', fileId: example.id, applied: example.inspection.applied, unsupported: [], notes };
  }
  return { source: 'davelyx_default', fileId: null, applied: {}, unsupported: [], notes };
}

/** Prepare job content: outline/tasks and the inputs to use. No AI calls. */
export async function prepareJob({ db, job, order }) {
  const facts = buildFacts(order);
  if (!facts.activities.length) throw new AppError(422, 'NO_ACTIVITIES', 'Add your weekly activities before generating.');
  const mine = (kind) => latestFile(db, `code_id = $1 and kind = '${kind}'`, [job.code_id]);
  const admins = (kind) => latestFile(db, `owner = 'admin' and kind = '${kind}'`, []);
  const [reportTemplate, slidesTemplate, referenceReport, referenceSlides, defaultTemplate, instructions] = await Promise.all([
    mine('report_template'), mine('slides_template'), admins('reference_report'), admins('reference_slides'), admins('reference_template'), admins('reference_instructions'),
  ]);
  const { rows: studentFiles } = await db.query(
    `select id, kind from siwes.files where code_id = $1 and kind in ('student_instructions', 'supporting_document', 'logbook') and active and deleted_at is null order by created_at`, [job.code_id]);
  const base = {
    kind: job.kind,
    reference: job.kind === 'report' ? referenceReport?.inspection || null : referenceSlides?.inspection || null,
    instructionsFileId: instructions?.id || null,
    referenceFileId: (job.kind === 'report' ? referenceReport?.id : referenceSlides?.id) || null,
    studentFiles: studentFiles.map((f) => ({ id: f.id, kind: f.kind })),
    formatting: chooseFormatting(job.kind, { student: job.kind === 'report' ? reportTemplate : slidesTemplate, example: referenceSlides }),
    usage: { input: 0, output: 0 },
    removed: [],
    styleWarnings: 0,
  };
  if (job.kind === 'report') {
    const outline = chooseOutline({
      templateInspection: reportTemplate?.inspection?.format === 'docx' ? reportTemplate.inspection : null,
      defaultTemplateInspection: defaultTemplate?.inspection,
    });
    return { ...base, outline, tasks: planReport(outline, facts), drafted: {}, cursor: 0 };
  }
  const { rows: [report] } = await db.query(
    `select content from siwes.generation_jobs where code_id = $1 and kind = 'report' and status = 'succeeded' and content is not null order by finished_at desc limit 1`, [job.code_id]);
  return { ...base, slideSource: report?.content?.report ? 'report' : 'records', reportContent: report?.content?.report || null, drafted: {}, cursor: 0 };
}

/** Run AI drafting for the next task(s). Returns updated content and whether drafting is complete. */
export async function draftNext({ llm, content, order, budgetMs = 40000, styleNotes = '', referenceText = '' }) {
  const facts = buildFacts(order, content.material);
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
      const bullets = (s.bullets || []).slice(0, 6).map((b) => ({ ...b, problems: checkParagraph({ ...b, kind: 'experience' }, facts, { referenceIndex, exampleNames: names }) }));
      const kept = bullets.filter((b) => !b.problems.length).map(({ text, sources, role }) => ({ text, sources, role }));
      for (const b of bullets.filter((x) => x.problems.length)) content.removed.push({ section: s.title, problems: b.problems });
      content.styleWarnings += kept.filter((b) => plainEnglishIssues(b.text).length).length;
      return { title: String(s.title).slice(0, 90), bullets: kept, notes: String(s.notes || '').slice(0, 800) };
    }).filter((s) => s.bullets.length);
    content.cursor = 1;
    return { content, done: true, progress: 0.8 };
  }

  while (content.cursor < content.tasks.length && Date.now() - started < budgetMs) {
    const task = content.tasks[content.cursor];
    const chapterTitle = task.ci >= 0 ? content.outline.chapters[task.ci].title : 'Preliminary pages';
    const { paragraphs, removed, styleWarnings } = await draftTask({ llm, task, facts, outline: content.outline, chapterTitle, styleNotes, referenceIndex, names, usage: content.usage });
    content.drafted[content.cursor] = paragraphs;
    content.removed.push(...removed);
    content.styleWarnings = (content.styleWarnings || 0) + styleWarnings;
    content.cursor += 1;
  }
  const done = content.cursor >= content.tasks.length;
  return { content, done, progress: 0.1 + 0.7 * (content.cursor / content.tasks.length), stageLabel: done ? null : content.tasks[content.cursor]?.title };
}

/** Assemble the final document model from drafted content (no AI). */
export function assembleReport(content, order) {
  const facts = buildFacts(order, content.material);
  const datesOf = (week) => facts.activities.find((a) => a.week === week)?.dates || '';
  const chapters = content.outline.chapters.map((ch, ci) => ({
    title: ch.title,
    sections: ch.sections.map((s, si) => {
      const idx = content.tasks.map((t, i) => [t, i]).filter(([t]) => t.ci === ci && t.si === si);
      if (s.purpose === 'weeks') {
        return {
          title: s.title, purpose: 'weeks', paragraphs: [],
          subsections: idx.map(([t, i]) => ({ title: `Week ${t.week}${datesOf(t.week) ? ` (${datesOf(t.week)})` : ''}`, week: t.week, paragraphs: content.drafted[i] || [] })),
        };
      }
      return { title: s.title, purpose: s.purpose, paragraphs: idx.flatMap(([, i]) => content.drafted[i] || []) };
    }),
  }));
  const abstractIdx = content.tasks.findIndex((t) => t.purpose === 'abstract');
  return {
    abstract: content.drafted[abstractIdx] || [],
    chapters,
    references: facts.references.map((r) => r.text),
    logbook: facts.weeks.map((w) => ({ week: w, dates: datesOf(w), rows: facts.activities.filter((a) => a.week === w).map((a) => ({ id: a.id, text: a.text, role: a.role })) })),
    outlineSource: content.outline.source,
  };
}

export function isTransient(error) { return error instanceof TransientAiError; }
export { MAX_ATTEMPTS, ROLE_STRENGTH };
