// Turns the administrator's example documents into STYLE guidance for the writer: tone, depth,
// paragraph length, numbering and structure. Facts never travel from an example into a
// student's report: excerpts are redacted (names, numbers, contacts, places), the AI is told
// they are style-only, and validate.js rejects copied wording and names found in the examples.
import JSZip from 'jszip';

const TITLES = /\b(Mr|Mrs|Ms|Miss|Dr|Engr|Prof|Pharm|Arc|Barr|Chief|Alhaji|Alhaja|Pastor|Rev)\.?\s+(?:[A-Z][\w'-]*\.?\s*){1,4}/g;
const CAPITALISED = /\b[A-Z][a-z][\w'-]*\b/g;
const PROPER_RUN = /\b[A-Z][a-z][\w'-]*(?:\s+(?:of\s+|and\s+|&\s+)?[A-Z][\w'-]*)+/g;

/** Lower-case words used in a text: a capitalised word that also appears in lower case is ordinary. */
const COMMON = 'a an the this that these those it its in on at by for from with during after before while when where which who what how why call contact there here as also however therefore thus furthermore moreover finally firstly secondly lastly each every all some most many such other both either neither our my your his her their we they he she you i'.split(' ');
export function vocabulary(text) {
  return new Set([...COMMON, ...(String(text).match(/\b[a-z][a-z'-]+\b/g) || [])]);
}

// A capitalised word opening a sentence is kept when it looks like a technical term, not a name.
const TECHNICAL_WORD = /^[A-Z][a-z]{4,}(ic|ics|ion|ions|ing|ity|ment|ance|ence|al|ive|ous|ure|ology|graphy|meter|ics|ism|ness|ers?)$/;
const sentenceStart = (all, at) => /(^|[.!?:]\s+|\n\s*)$/.test(all.slice(Math.max(0, at - 4), at));

/** Remove anything that could identify a person, organisation or place, and all figures. */
export function redact(text, vocab = vocabulary(text)) {
  return String(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]')
    .replace(/(?:\+?234|0)[789][01]\d{8}\b/g, '[phone]')
    .replace(/https?:\/\/\S+/g, '[link]')
    .replace(TITLES, '[name] ')
    .replace(CAPITALISED, (w, at, all) => (vocab.has(w.toLowerCase()) || (sentenceStart(all, at) && TECHNICAL_WORD.test(w)) ? w : '[name]'))
    .replace(/\[name\](?:\s+(?:of|and|&)?\s*\[name\])+/g, '[name]')
    .replace(/\b\d+(?:[.,:/-]\d+)*\b/g, '[n]')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Proper-noun phrases in an example document that are not in the student's own records. */
export function exampleNames(referenceText, studentText = '') {
  const vocab = vocabulary(referenceText);
  const own = String(studentText).toLowerCase();
  const out = new Set();
  for (const m of String(referenceText).matchAll(TITLES)) out.add(m[0].trim().replace(/\s+(The|In|At|On)$/, ''));
  for (const m of String(referenceText).matchAll(PROPER_RUN)) {
    const ws = m[0].split(/\s+/).filter((w) => /^[A-Z]/.test(w));
    if (ws.some((w) => !vocab.has(w.toLowerCase()))) out.add(m[0].trim());
  }
  return [...out].filter((n) => n.length >= 5 && !own.includes(n.toLowerCase())).slice(0, 500);
}

const words = (s) => String(s).split(/\s+/).filter(Boolean).length;
const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
const paragraphsOf = (text) => String(text).split(/\n+/).map((p) => p.trim()).filter(Boolean);

/** Style profile of an example technical report (DOCX text + inspection). */
export function reportStyleGuide(referenceText, inspection) {
  if (!referenceText) return '';
  const vocab = vocabulary(referenceText);
  const paras = paragraphsOf(referenceText).filter((p) => words(p) >= 25);
  if (!paras.length) return '';
  const sentences = paras.flatMap((p) => p.split(/(?<=[.!?])\s+/)).filter((s) => words(s) > 3);
  const firstPerson = paras.filter((p) => /\b(I|my)\b/.test(p)).length / paras.length;
  const weStyle = paras.filter((p) => /\b(we|our)\b/i.test(p)).length / paras.length;
  const passive = paras.filter((p) => /\b(was|were|is|are)\s+\w+ed\b/.test(p)).length / paras.length;
  const headings = (inspection?.applied?.headings || []).map((h) => h.text);
  const numbered = headings.filter((h) => /^\d+(\.\d+)+\s/.test(h)).length;
  const tables = (referenceText.match(/^\s*table\s+\d/gim) || []).length;
  const figures = (referenceText.match(/^\s*(figure|fig\.)\s+\d/gim) || []).length;
  const avgWordLength = (p) => p.replace(/[^a-z\s]/gi, '').split(/\s+/).filter(Boolean).reduce((n, w, _i, all) => n + w.length / all.length, 0);

  // Up to three general paragraphs (no "I"/"my": nothing about that student's own work) as redacted
  // samples, preferring the simplest wording, because DAVELYX writes for ND1 students.
  const samples = paras
    .filter((p) => !/\b(I|my|me|mine)\b/.test(p) && words(p) >= 30 && words(p) <= 170)
    .sort((a, b) => avgWordLength(a) - avgWordLength(b))
    .slice(0, 3)
    .map((p) => redact(p, vocab));

  const lines = [
    'STYLE GUIDE taken from the administrator\'s example report. Use it ONLY for tone, level of technical detail, paragraph length and structure. Never take any fact, name, organisation, activity, figure or result from it.',
    `- Typical paragraph length: about ${avg(paras.map(words))} words; typical sentence length: about ${avg(sentences.map(words))} words.`,
    `- Voice: ${firstPerson > 0.25 ? 'first person singular ("I") for the student\'s own work' : weStyle > 0.25 ? 'the example uses "we", but write "I" for this student\'s own work' : 'mostly impersonal; keep experience paragraphs in first person singular but restrained'}${passive > 0.3 ? ', with frequent passive constructions in technical explanation' : ''}.`,
    `- Technical depth: explain the purpose, procedure and principle behind each activity, as the example does${tables ? '; the example also summarises information in tables' : ''}${figures ? ' and refers to figures' : ''}.`,
  ];
  if (numbered) lines.push('- Sections are numbered in decimal style (1.1, 1.2, 2.1 ...).');
  if (samples.length) lines.push('REDACTED STYLE SAMPLES (imitate register and depth only; [name] and [n] mark removed details):', ...samples.map((s, i) => `Sample ${i + 1}: ${s}`));
  return lines.join('\n');
}

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Read every slide's text from a PPTX. */
export async function pptxSlidesText(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml/.exec(a)[1]) - Number(/(\d+)\.xml/.exec(b)[1]));
  const slides = [];
  for (const n of names.slice(0, 80)) {
    const xml = await zip.file(n).async('string');
    const paras = [...xml.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
      .map((m) => decode([...m[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join('')).trim())
      .filter(Boolean);
    slides.push({ title: paras[0] || '', bullets: paras.slice(1) });
  }
  return slides;
}

const GENERIC_SLIDE_TITLE = /\b(introduction|overview|objective|outline|agenda|organi[sz]ation|profile|structure|department|unit|activit|experience|week|skills?|knowledge|challenges?|problems?|solutions?|lessons?|conclusion|recommendation|summary|reference|questions?|thank|appreciation|acknowledg|methodolog|scope|background|training)\w*/i;

/** Style profile of an example presentation. Only generic section titles are shown, never content. */
export function slidesStyleGuide(slides) {
  if (!slides?.length) return '';
  const content = slides.filter((s) => s.bullets.length);
  const text = slides.map((s) => [s.title, ...s.bullets].join('\n')).join('\n');
  const vocab = vocabulary(text);
  const ordinary = (w) => GENERIC_SLIDE_TITLE.test(w) || vocab.has(w.toLowerCase()) || /^(of|and|the|&|to|in|on|for|my|at|i|ii|iii|-|:)$/i.test(w);
  const titles = [...new Set(slides.map((s) => s.title.trim())
    .filter((t) => t.length < 60 && GENERIC_SLIDE_TITLE.test(t) && !/\d/.test(t) && t.split(/\s+/).every(ordinary)))].slice(0, 15);
  return [
    'STYLE GUIDE taken from the administrator\'s example presentation (structure and density only; never reuse its facts):',
    `- About ${slides.length} slides; about ${avg(content.map((s) => s.bullets.length))} bullets per content slide; about ${avg(content.flatMap((s) => s.bullets).map(words))} words per bullet.`,
    titles.length ? `- Section slides in the example are titled like: ${titles.join('; ')}.` : '',
  ].filter(Boolean).join('\n');
}
