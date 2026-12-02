// Report structure. Chosen deterministically (no AI cost):
//   1. the student's uploaded DOCX template headings, if usable;
//   2. otherwise the administrator's reference report headings;
//   3. otherwise the built-in DAVELYX five-chapter structure.
// Every section has a `purpose` telling the writer what it may contain and which records feed it.

const DEFAULT_CHAPTERS = [
  { title: 'CHAPTER ONE: INTRODUCTION', sections: [
    { title: 'Background of SIWES', purpose: 'general:siwes_background' },
    { title: 'Objectives of SIWES', purpose: 'general:siwes_objectives' },
    { title: 'Aim and Scope of this Report', purpose: 'report_scope' },
  ] },
  { title: 'CHAPTER TWO: DESCRIPTION OF THE ORGANISATION', sections: [
    { title: 'Brief Profile of the Organisation', purpose: 'organisation_profile' },
    { title: 'Department or Unit of Attachment', purpose: 'organisation_unit' },
    { title: 'Organisational Structure', purpose: 'organisation_structure' },
  ] },
  { title: 'CHAPTER THREE: TRAINING ACTIVITIES AND EXPERIENCE', sections: [{ title: 'Weekly Training Activities', purpose: 'weeks' }] },
  { title: 'CHAPTER FOUR: TECHNICAL KNOWLEDGE AND SKILLS ACQUIRED', sections: [
    { title: 'Technical Explanation of Work Carried Out', purpose: 'technical' },
    { title: 'Skills Acquired', purpose: 'skills' },
  ] },
  { title: 'CHAPTER FIVE: SUMMARY, CONCLUSION AND RECOMMENDATIONS', sections: [
    { title: 'Summary of Experience', purpose: 'summary' },
    { title: 'Conclusion', purpose: 'conclusion' },
    { title: 'Recommendations', purpose: 'recommendations' },
  ] },
];

const PRELIM = /^(title page|declaration|certification|dedication|acknowledg|abstract|table of contents|contents|list of (tables|figures)|references|bibliography|appendi)/i;

export function outlineFromHeadings(headings) {
  const chapters = [];
  for (const h of headings || []) {
    const text = String(h.text || '').trim();
    if (!text || text.length > 160 || PRELIM.test(text)) continue;
    if (h.level === 0 || /^chapter\b/i.test(text)) chapters.push({ title: text.toUpperCase() === text ? text : text, sections: [] });
    else if (chapters.length) chapters[chapters.length - 1].sections.push({ title: text, purpose: `template:${text}` });
  }
  const usable = chapters.filter((c) => c.title);
  for (const c of usable) if (!c.sections.length) c.sections.push({ title: c.title.replace(/^chapter\s+\w+\s*[:.-]?\s*/i, '') || c.title, purpose: `template:${c.title}` });
  return usable.length >= 2 ? usable : null;
}

export function chooseOutline({ templateInspection, referenceInspection }) {
  const fromTemplate = outlineFromHeadings(templateInspection?.applied?.headings);
  if (fromTemplate) return { source: 'student_template', chapters: fromTemplate };
  const fromReference = outlineFromHeadings(referenceInspection?.applied?.headings);
  if (fromReference) return { source: 'reference_document', chapters: fromReference };
  return { source: 'davelyx_default', chapters: structuredClone(DEFAULT_CHAPTERS) };
}

/** Which of the student's activities feed a section (by purpose and keyword overlap for template headings). */
export function activitiesForSection(section, facts) {
  const p = section.purpose;
  if (['weeks', 'technical', 'skills', 'summary'].includes(p)) return facts.activities;
  if (p.startsWith('template:')) {
    const words = p.slice(9).toLowerCase().split(/\W+/).filter((w) => w.length > 3);
    const generic = /activit|experience|training|work|week|task|duties|practical|skill|technical|project/i.test(p);
    if (generic) return facts.activities;
    return facts.activities.filter((a) => words.some((w) => a.text.toLowerCase().includes(w)));
  }
  return [];
}
