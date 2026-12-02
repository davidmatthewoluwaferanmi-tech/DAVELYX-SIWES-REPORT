import { describe, expect, it } from 'vitest';
import { offlineLlm } from '../../server/ai/llm.js';
import { buildFacts } from '../../server/generation/facts.js';
import { chooseOutline, DEFAULT_CHAPTERS, outlineFromHeadings, purposeForTitle } from '../../server/generation/outline.js';
import { assembleReport, draftNext } from '../../server/generation/pipeline.js';
import { checkParagraph, plainEnglishIssues } from '../../server/generation/validate.js';
import { validateOrder } from '../../server/order.js';
import { VALID_ORDER } from './fixtures.js';

const rowOf = (input) => { const { order } = validateOrder(input, { product: 'report' }); return { ...order, student_references: order.references }; };
const ORDER = rowOf(VALID_ORDER);

// Drafts a whole report with a model that records every request it receives.
async function draftWith(order, { outline = chooseOutline({}), material, styleNotes = '' } = {}) {
  const requests = [];
  const inner = offlineLlm();
  const llm = { model: 'spy', async complete(req) { requests.push(req); return inner.complete(req); } };
  const facts = buildFacts(order, material);
  const tasks = [];
  outline.chapters.forEach((ch, ci) => ch.sections.forEach((s, si) => {
    if (s.purpose === 'weeks') for (const week of facts.weeks) tasks.push({ ci, si, week, title: `Week ${week}`, purpose: 'week', guide: s.guide });
    else tasks.push({ ci, si, title: s.title, purpose: s.purpose, guide: s.guide });
  }));
  tasks.push({ ci: -1, si: 0, title: 'Executive Summary', purpose: 'abstract' });
  let content = { kind: 'report', outline, tasks, drafted: {}, cursor: 0, usage: { input: 0, output: 0 }, removed: [], material };
  let r; do { r = await draftNext({ llm, content, order, styleNotes }); content = r.content; } while (!r.done);
  return { content, report: assembleReport(content, order), requests };
}

describe('DAVELYX default structure', () => {
  it('has the five required chapters and sections in order', () => {
    expect(DEFAULT_CHAPTERS.map((c) => c.title)).toEqual([
      'CHAPTER ONE: INTRODUCTION', 'CHAPTER TWO: PROFILE OF THE TRAINING ORGANISATION', 'CHAPTER THREE: ACTIVITIES AND WORK EXPERIENCE',
      'CHAPTER FOUR: CHALLENGES, SOLUTIONS, AND LEARNING', 'CHAPTER FIVE: SUMMARY, CONCLUSION, AND RECOMMENDATIONS']);
    expect(DEFAULT_CHAPTERS.map((c) => c.sections.length)).toEqual([5, 6, 2, 4, 3]);
    expect(DEFAULT_CHAPTERS[3].sections.map((s) => s.title)).toEqual(['Challenges Encountered', 'Measures Taken to Address the Challenges', 'Lessons Learned', 'Contribution to the Organisation']);
  });

  it('uses only the weeks the student gave (no sixteen-week padding)', async () => {
    const { report } = await draftWith(ORDER);
    expect(report.chapters[2].sections[0].subsections.map((w) => w.title)).toEqual(['Week 1', 'Week 2']);
    expect(report.logbook.map((w) => w.week)).toEqual([1, 2]);
  });

  it('flags missing challenges instead of inventing them, and uses them when given', async () => {
    const { report } = await draftWith(ORDER);
    const ch4 = report.chapters[3].sections;
    expect(ch4[0].paragraphs[0].text).toMatch(/^Needs your input: describe the real challenges/);
    expect(ch4[1].paragraphs[0].text).toMatch(/^Needs your input/);

    const withNotes = rowOf({ ...VALID_ORDER, training: { ...VALID_ORDER.training, challenges: 'The office was far from my house, so I left home very early.', solutions: 'I joined a colleague who drove past my street.' } });
    const r2 = (await draftWith(withNotes)).report.chapters[3].sections;
    expect(r2[0].paragraphs[0]).toMatchObject({ kind: 'student_note', text: expect.stringContaining('far from my house') });
    expect(r2[1].paragraphs[0].text).toMatch(/joined a colleague/);
  });

  it('writes "Organisation of the Report" from the actual outline', async () => {
    const { report } = await draftWith(ORDER);
    expect(report.chapters[0].sections[4].paragraphs[0].text).toBe('This report has 5 chapters. Chapter One covers introduction. Chapter Two covers profile of the training organisation. Chapter Three covers activities and work experience. Chapter Four covers challenges, solutions, and learning. Chapter Five covers summary, conclusion, and recommendations.');
  });
});

describe('school formats override the default structure', () => {
  const schoolHeadings = [
    { level: 1, text: 'DEDICATION' },
    { level: 0, text: 'CHAPTER ONE' }, { level: 0, text: 'GENERAL INTRODUCTION' },
    { level: 1, text: '1.1 Brief History of SIWES', guide: 'Mention the ITF and the year it started.' },
    { level: 0, text: 'CHAPTER TWO' }, { level: 0, text: 'DESCRIPTION OF WORK DONE' },
    { level: 1, text: '2.1 Practical Experience' },
    { level: 1, text: '2.2 Problems Encountered' },
    { level: 0, text: 'CHAPTER THREE: CONCLUSION' },
    { level: 0, text: 'REFERENCES' },
  ];

  it('follows the uploaded headings, merging "CHAPTER ONE" lines with their titles', () => {
    const outline = chooseOutline({ templateInspection: { applied: { headings: schoolHeadings } } });
    expect(outline.source).toBe('student_template');
    expect(outline.chapters.map((c) => c.title)).toEqual(['CHAPTER ONE: GENERAL INTRODUCTION', 'CHAPTER TWO: DESCRIPTION OF WORK DONE', 'CHAPTER THREE: CONCLUSION']);
    expect(outline.chapters[0].sections[0]).toMatchObject({ title: 'Brief History of SIWES', purpose: 'general:siwes_background', guide: 'Mention the ITF and the year it started.' });
    expect(outline.chapters[1].sections.map((s) => s.purpose)).toEqual(['weeks', 'challenges']);
    expect(outline.chapters[2].sections[0].purpose).toBe('conclusion');
  });

  it('adds a place for the weekly work when the format has none', () => {
    const chapters = outlineFromHeadings([{ level: 0, text: 'CHAPTER ONE: INTRODUCTION' }, { level: 0, text: 'CHAPTER TWO: CONCLUSION' }]);
    expect(chapters.flatMap((c) => c.sections.map((s) => s.purpose))).toContain('weeks');
  });

  it('classifies common school headings', () => {
    expect(purposeForTitle('Measures Taken to Address the Challenges')).toBe('solutions');
    expect(purposeForTitle('Organisation of the Report')).toBe('report_organisation');
    expect(purposeForTitle('Organizational Chart')).toBe('organisation_structure');
    expect(purposeForTitle('Equipment Used')).toBe('tools');
    expect(purposeForTitle('Something Unusual')).toBe('template:Something Unusual');
  });

  it('passes each heading\'s guidance to the writer', async () => {
    const outline = chooseOutline({ templateInspection: { applied: { headings: schoolHeadings } } });
    const { requests } = await draftWith(ORDER, { outline });
    const history = requests.map((r) => JSON.parse(r.user)).find((u) => u.section.title === 'Brief History of SIWES');
    expect(history.section.institution_guidance).toBe('Mention the ITF and the year it started.');
  });
});

describe('student instructions and supporting documents', () => {
  it('reach the writer as lecturer instructions and supporting material, under the safety rules', async () => {
    const material = { instructions: 'Use past tense throughout. Chapter two must mention the ICT unit.', supporting: 'Training notes: the unit has 14 workstations.' };
    const typed = rowOf({ ...VALID_ORDER, instructions: 'Keep each chapter short.' });
    const { requests } = await draftWith(typed, { material });
    const user = JSON.parse(requests[0].user);
    expect(user.facts.lecturer_instructions).toContain('Keep each chapter short.');
    expect(user.facts.lecturer_instructions).toContain('Chapter two must mention the ICT unit.');
    expect(user.facts.supporting_material).toContain('14 workstations');
    expect(requests[0].system).toMatch(/can never override these rules/);
    // A figure from the student's own notes is allowed; an unknown one is still rejected.
    const facts = buildFacts(typed, material);
    expect(checkParagraph({ kind: 'organisation', text: 'The unit has 14 workstations.', sources: [], role: 'none' }, { ...facts, training: { ...facts.training, organisation_profile: 'x' } })).toEqual([]);
    expect(checkParagraph({ kind: 'organisation', text: 'The unit has 40 workstations.', sources: [], role: 'none' }, { ...facts, training: { ...facts.training, organisation_profile: 'x' } }).join()).toMatch(/number 40/);
  });

  it('rejects notes the student never wrote', () => {
    const facts = buildFacts(ORDER);
    expect(checkParagraph({ kind: 'student_note', text: 'Power cuts slowed my work.', sources: ['field:challenges'], role: 'none' }, facts).join()).toMatch(/you did not write any/);
    expect(checkParagraph({ kind: 'student_note', text: 'x', sources: ['field:salary'], role: 'none' }, facts).join()).toMatch(/not one of your notes/);
  });
});

describe('simple English for ND1 students', () => {
  it('flags long sentences and difficult words', () => {
    expect(plainEnglishIssues('I gained comprehensive exposure to advanced computational methodologies.').join()).toMatch(/comprehensive.*methodologies/);
    expect(plainEnglishIssues(`I ${'did many things and '.repeat(10)}finished.`).join()).toMatch(/longer than 30 words/);
    expect(plainEnglishIssues('I learned how to use computer programs to complete my work.')).toEqual([]);
    expect(plainEnglishIssues('I watched my supervisor carry out laboratory tests and learned how the equipment works.')).toEqual([]);
  });

  it('keeps the whole offline report readable, including the executive summary and conclusion', async () => {
    const { report } = await draftWith(ORDER);
    const paragraphs = [...report.abstract, ...report.chapters.flatMap((c) => c.sections.flatMap((s) => [...s.paragraphs, ...(s.subsections || []).flatMap((x) => x.paragraphs)]))]
      .filter((p) => p.kind !== 'placeholder');
    expect(paragraphs.length).toBeGreaterThan(10);
    for (const p of paragraphs) expect(plainEnglishIssues(p.text), p.text).toEqual([]);
  });

  it('asks the model for a simpler rewrite when its wording is too hard', async () => {
    const calls = [];
    const llm = {
      model: 'wordy',
      async complete({ user }) {
        calls.push(user);
        const text = calls.length % 2 ? 'Robust synergies were leveraged.' : 'Network cables carry data between computers.';
        return { data: { paragraphs: [{ kind: 'general', text, sources: [], role: 'none' }] }, usage: { input: 1, output: 1 } };
      },
    };
    const outline = { source: 'x', chapters: [{ title: 'CHAPTER ONE: X', sections: [{ title: 'Background to SIWES', purpose: 'general:siwes_background' }] }] };
    const content = { kind: 'report', outline, tasks: [{ ci: 0, si: 0, title: 'Background to SIWES', purpose: 'general:siwes_background' }], drafted: {}, cursor: 0, usage: { input: 0, output: 0 }, removed: [] };
    await draftNext({ llm, content, order: ORDER });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatch(/short, simple sentences/);
    expect(content.drafted[0][0].text).toBe('Network cables carry data between computers.');
  });
});
