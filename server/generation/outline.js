// Report structure. Chosen deterministically (no AI cost):
//   1. the student's uploaded DOCX school format, if its headings are usable;
//   2. otherwise the administrator's official default template (structure only);
//   3. otherwise the built-in DAVELYX default below (the same structure).
// Every section has a `purpose` telling the writer what it may contain and which records feed it.
// Page formatting is NOT taken from here: see render/format.js.

export const DEFAULT_CHAPTERS = [
  { title: 'CHAPTER ONE: INTRODUCTION', sections: [
    { title: 'Background to SIWES', purpose: 'general:siwes_background', guide: "Explain SIWES and how it links classroom learning with real workplace practice, and why it matters to the student's programme." },
    { title: 'Objectives of SIWES', purpose: 'general:siwes_objectives', guide: "State the objectives that apply to this student's experience: practical work methods, using classroom knowledge, technical and professional skills, workplace tools and safety, and preparation for work." },
    { title: 'Scope and Duration of Training', purpose: 'report_scope', guide: "State the organisation, location, unit(s), start and end dates and total duration, and the main areas covered." },
    { title: 'Relevance of SIWES to the Programme of Study', purpose: 'relevance', guide: "Explain how the tasks relate to the student's courses, skills and career plans in their department." },
    { title: 'Organisation of the Report', purpose: 'report_organisation', guide: "Briefly describe what Chapters One to Five and the appendices contain." },
  ] },
  { title: 'CHAPTER TWO: PROFILE OF THE TRAINING ORGANISATION', sections: [
    { title: 'Overview and History', purpose: 'organisation_profile', guide: "A short, verified background of the organisation." },
    { title: 'Location and Nature of Business/Services', purpose: 'organisation_location', guide: "Where it is, and its main activities, products or services." },
    { title: 'Organisational Structure', purpose: 'organisation_structure', guide: "An approved organisational chart or simple diagram, and the relevant reporting lines." },
    { title: 'Department/Unit of Placement', purpose: 'organisation_unit', guide: "The unit(s) where the student worked, their functions, and the student's role as a trainee." },
    { title: 'Tools, Equipment, Software, and Materials', purpose: 'tools', guide: "List and explain only the tools, equipment, software and materials used or seen during the placement." },
    { title: 'Workplace Rules and Health, Safety, and Ethics', purpose: 'safety', guide: "Relevant safety procedures, attendance rules, confidentiality, professional conduct and protective equipment, where they apply." },
  ] },
  { title: 'CHAPTER THREE: ACTIVITIES AND WORK EXPERIENCE', sections: [
    { title: 'Summary of Work Activities', purpose: 'weeks', guide: "A clear overview of the main tasks performed, observed or assisted with, organised by week or activity area." },
    { title: 'Skills and Competencies Acquired', purpose: 'skills', guide: "Technical skills and other competencies (communication, teamwork, time management, problem-solving, documentation, digital skills) that genuinely apply." },
  ] },
  { title: 'CHAPTER FOUR: CHALLENGES, SOLUTIONS, AND LEARNING', sections: [
    { title: 'Challenges Encountered', purpose: 'challenges', guide: "Actual challenges only, such as unfamiliar equipment, limited access, technical issues or adapting to work routines. No unsupported claims." },
    { title: 'Measures Taken to Address the Challenges', purpose: 'solutions', guide: "Genuine responses: guidance sought, training received, troubleshooting, practice, teamwork." },
    { title: 'Lessons Learned', purpose: 'lessons', guide: "Technical, professional, safety, ethical and organisational lessons." },
    { title: 'Contribution to the Organisation', purpose: 'contribution', guide: "Specific, modest, verifiable contributions, where applicable." },
  ] },
  { title: 'CHAPTER FIVE: SUMMARY, CONCLUSION, AND RECOMMENDATIONS', sections: [
    { title: 'Summary', purpose: 'summary', guide: "Summarise the placement, the main units or tasks covered and the skills gained." },
    { title: 'Conclusion', purpose: 'conclusion', guide: "How the experience connected classroom learning with workplace practice and helped the student develop." },
    { title: 'Recommendations', purpose: 'recommendations', guide: "Recommendations to (a) the training organisation, (b) the institution/department, (c) the SIWES Directorate/ITF and (d) future SIWES students, based on the experience." },
  ] },
];

// Heading text -> purpose. Order matters: the first match wins.
const PURPOSES = [
  [/objective/i, 'general:siwes_objectives'],
  [/(background|history|overview|brief).*(siwes|scheme|industrial training|programme)|^(about|what is) siwes|^background$/i, 'general:siwes_background'],
  [/scope|duration|aim of (the|this) report|purpose of (the|this) report/i, 'report_scope'],
  [/relevance|importance|significance/i, 'relevance'],
  [/organi[sz]ation of (the|this) report|report (layout|organi[sz]ation|structure)|structure of (the|this) report/i, 'report_organisation'],
  [/organi[sz]ation(al)? (structure|chart)|organogram|management structure/i, 'organisation_structure'],
  [/location|nature of (business|service)|services? (rendered|offered|provided)|business/i, 'organisation_location'],
  [/history|overview|profile|about the (company|organi[sz]ation|establishment)|establishment|description of the (company|organi[sz]ation)/i, 'organisation_profile'],
  [/department|unit|section of (placement|attachment)|place of (attachment|placement)/i, 'organisation_unit'],
  [/tool|equipment|software|material|machine|apparatus|instrument/i, 'tools'],
  [/safety|rules|ethic|regulation|precaution|hazard/i, 'safety'],
  [/measure|solution|overc[ao]me|address(ed|ing)? the/i, 'solutions'],
  [/challenge|problem|difficult|constraint/i, 'challenges'],
  [/lesson|learn/i, 'lessons'],
  [/contribution/i, 'contribution'],
  [/skill|competenc|knowledge (gained|acquired)|experience (gained|acquired)/i, 'skills'],
  [/week|activit|work (done|experience)|training (activities|experience)|job description|duties|tasks|practical/i, 'weeks'],
  [/technical|principle|theory|procedure|method/i, 'technical'],
  [/recommendation|suggestion/i, 'recommendations'],
  [/conclusion/i, 'conclusion'],
  [/summary/i, 'summary'],
  [/introduction/i, 'general:siwes_background'],
];

export function purposeForTitle(title) {
  const t = String(title).replace(/^\d+(\.\d+)*\.?\s*/, '');
  for (const [re, purpose] of PURPOSES) if (re.test(t)) return purpose;
  return `template:${t}`;
}

const PRELIM = /^(title page|cover page|declaration|certification|dedication|acknowledg|abstract|executive summary|table of contents|contents|list of (tables|figures|abbreviations|plates)|references|bibliography|appendi)/i;
const CHAPTER_ONLY = /^chapter\s+([a-z]+|\d+)\s*[:.\-–]?\s*$/i;

/** Chapters and sections from a template's headings. Returns null when there are not enough. */
export function outlineFromHeadings(headings) {
  const chapters = [];
  let pendingLabel = null;
  for (const h of headings || []) {
    const text = String(h.text || '').trim().replace(/\s+/g, ' ');
    if (!text || text.length > 160) continue;
    if (PRELIM.test(text.replace(/^\d+(\.\d+)*\.?\s*/, ''))) { pendingLabel = null; continue; }
    if (CHAPTER_ONLY.test(text)) { pendingLabel = text.replace(/[:.\-–\s]+$/, ''); continue; }
    const isChapter = /^chapter\b/i.test(text) || (h.level === 0 && !/^\d+\.\d+/.test(text));
    if (pendingLabel || isChapter) {
      chapters.push({ title: pendingLabel ? `${pendingLabel.toUpperCase()}: ${text}` : text, sections: [], ...(h.guide ? { guide: h.guide } : {}) });
      pendingLabel = null;
    } else if (chapters.length) {
      const title = text.replace(/^\d+(\.\d+)*\.?\s*/, '');
      chapters[chapters.length - 1].sections.push({ title, purpose: purposeForTitle(title), ...(h.guide ? { guide: h.guide } : {}) });
    }
  }
  if (pendingLabel) chapters.push({ title: pendingLabel.toUpperCase(), sections: [] });
  for (const c of chapters) {
    if (!c.sections.length) {
      const name = c.title.replace(/^chapter\s+\w+\s*[:.\-–]?\s*/i, '') || c.title;
      c.sections.push({ title: name, purpose: purposeForTitle(name), ...(c.guide ? { guide: c.guide } : {}) });
    }
  }
  // Every report needs somewhere to describe the weekly work.
  if (chapters.length >= 2 && !chapters.some((c) => c.sections.some((s) => s.purpose === 'weeks'))) {
    const target = chapters.find((c) => /activit|experience|work|training/i.test(c.title)) || chapters[Math.min(2, chapters.length - 1)];
    target.sections.unshift({ title: 'Summary of Work Activities', purpose: 'weeks' });
  }
  return chapters.length >= 2 ? chapters : null;
}

export function chooseOutline({ templateInspection, defaultTemplateInspection }) {
  const fromTemplate = outlineFromHeadings(templateInspection?.applied?.headings);
  if (fromTemplate) return { source: 'student_template', chapters: fromTemplate };
  const fromDefault = outlineFromHeadings(defaultTemplateInspection?.applied?.headings);
  if (fromDefault) return { source: 'davelyx_template', chapters: fromDefault };
  return { source: 'davelyx_default', chapters: structuredClone(DEFAULT_CHAPTERS) };
}

const WORK_PURPOSES = ['weeks', 'technical', 'skills', 'summary', 'tools', 'lessons', 'contribution', 'relevance', 'conclusion'];

/** Which of the student's activities feed a section (by purpose, or keyword overlap for unknown headings). */
export function activitiesForSection(section, facts) {
  const p = section.purpose;
  if (WORK_PURPOSES.includes(p)) return facts.activities;
  if (p === 'safety') return facts.activities.filter((a) => /safety|ppe|hazard|rule|orientation|induction|protective|ethic/i.test(a.text));
  if (p.startsWith('template:')) {
    const words = p.slice(9).toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    return facts.activities.filter((a) => words.some((w) => a.text.toLowerCase().includes(w)));
  }
  return [];
}
