// The blank DAVELYX default SIWES format, built by the same renderers customers get.
// Placeholders and guidance only: nothing from any real student or private reference file.
import { DEFAULT_CHAPTERS } from '../generation/outline.js';
import { renderDocx } from './docx.js';
import { reportModel } from './model.js';
import { renderPdf } from './pdf.js';

export const BLANK_ORDER = {
  student: {
    full_name: '[Your Full Name]', matric_no: '[Matriculation Number]', institution: '[Name of Your Institution]',
    department: '[Your Department]', faculty: 'School of [Your School]',
  },
  training: {
    type: 'SIWES', organisation: '[Name of Training Organisation]', location: '[Address of the Organisation]', unit: '[Department/Unit]',
    supervisor_name: '[Industry Supervisor\'s Name]', start_date: '[Start Date]', end_date: '[Month, Year]',
  },
  weeks: [],
};

const WEEK_GUIDE = 'Describe what you did this week in short, simple sentences. Say clearly whether you did the task yourself, helped someone, watched it being done, or learned about it. Explain any technical word simply.';

export function blankReport() {
  const chapters = DEFAULT_CHAPTERS.map((ch) => ({
    title: ch.title,
    sections: ch.sections.map((s) => (s.purpose === 'weeks'
      ? { title: s.title, purpose: s.purpose, paragraphs: [], subsections: [1, 2].map((w) => ({ title: `Week ${w} ([dates])`, week: w, paragraphs: [{ kind: 'guide', text: WEEK_GUIDE }] })) }
      : { title: s.title, purpose: s.purpose, paragraphs: [{ kind: 'guide', text: s.guide }] })),
  }));
  return {
    abstract: [{ kind: 'guide', text: 'Write about 150–250 words: where and when you did your training, what SIWES is for, the main units or activities, the key skills you learned, the challenges you faced and your overall conclusion. Use simple words and no citations.' }],
    chapters,
    references: ['[Author, A. (Year). Title of the book or manual. Publisher.] List only sources you actually used.'],
    logbook: [1, 2].map((w) => ({ week: w, dates: '[dates]', rows: [{ id: `w${w}a1`, text: '[Activity from your logbook]', role: 'performed' }, { id: `w${w}a2`, text: '[Another activity]', role: 'observed' }] })),
    outlineSource: 'davelyx_default',
  };
}

export async function renderDefaultFormat() {
  const model = reportModel(blankReport(), BLANK_ORDER);
  model.acknowledgements = [{ kind: 'guide', text: 'Thank your institution, the SIWES Directorate, your department, the training organisation, your supervisors, colleagues and anyone else who genuinely helped you.' }];
  model.meta.title = 'DAVELYX Default SIWES Report Format';
  model.meta.author = 'DAVELYX';
  const [docx, pdf] = await Promise.all([renderDocx(model, {}), renderPdf(model, {})]);
  return { docx: docx.buffer, pdf: pdf.buffer, model };
}
