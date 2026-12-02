// Deterministic checks of AI output against the student's records. The AI's promises are not
// trusted: anything that fails is repaired once and otherwise replaced with a visible
// "Needs your input" placeholder. Nothing here calls the AI.
import { sensitiveWarnings } from '../order.js';
import { ROLE_STRENGTH } from './facts.js';

const FIRST_PERSON_ACTION = /\b(I|we)\s+(personally\s+)?(performed|carried out|conducted|executed|installed|configured|repaired|operated|built|designed|developed|programmed|tested|measured|administered|treated|diagnosed|handled|fixed|replaced|wired|coded|implemented|led|managed)\b/i;
const FIRST_PERSON = /\b(I|my|me|we|our)\b/;
const CITATION = /\(([A-Z][A-Za-z&.' -]+),?\s+((?:19|20)\d{2}[a-z]?)\)|\[(\d{1,2})\]/g;
const NOTE_FIELDS = ['tools_used', 'challenges', 'solutions', 'contribution'];

// ---- Plain English for ND1 students ----
const HARD_WORDS = /\b(comprehensive|methodolog\w*|utili[sz]\w*|facilitat\w*|multifaceted|paramount|endeavou?r\w*|plethora|myriad|leverag\w*|holistic|synerg\w*|paradigm\w*|commenc\w*|aforementioned|notwithstanding|henceforth|invaluable|pivotal|meticulous\w*|intricac\w*|intricate|delv\w*|tapestry|underscor\w*|foster\w*|cognizan\w*|requisite|elucidat\w*|optimi[sz]\w*|ascertain\w*|plausib\w*|efficacious|salient|nuanc\w*|culminat\w*|indispensable|proficien\w*|acumen|realm|embark\w*|garner\w*)\b/gi;

/** Readability problems that make text unsuitable for an ND1 student (style, not accuracy). */
export function plainEnglishIssues(text) {
  const issues = [];
  const sentences = String(text).split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => /[a-z]/i.test(s));
  const counts = sentences.map((s) => s.split(/\s+/).length);
  const long = counts.filter((n) => n > 30).length;
  if (long) issues.push(`${long} sentence(s) longer than 30 words`);
  if (counts.length && counts.reduce((a, b) => a + b, 0) / counts.length > 22) issues.push('sentences are too long on average (aim for 8-18 words)');
  const hard = [...new Set((String(text).match(HARD_WORDS) || []).map((w) => w.toLowerCase()))];
  if (hard.length) issues.push(`uses difficult words: ${hard.slice(0, 5).join(', ')}`);
  return issues;
}

const RESULT_CLAIM =/\b(\d+(?:\.\d+)?\s?%|increased by|reduced by|improved by|accuracy of|efficiency of)\b/i;

function shingles(text, n = 8) {
  const words = String(text).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const out = new Set();
  for (let i = 0; i + n <= words.length; i++) out.add(words.slice(i, i + n).join(' '));
  return out;
}

export function buildReferenceIndex(referenceText) {
  return referenceText ? shingles(referenceText) : new Set();
}

/**
 * Check one paragraph. Returns a list of problems (empty = valid).
 * paragraph: { kind: 'experience'|'general'|'placeholder', text, sources: [ids], role }
 */
export function checkParagraph(p, facts, { referenceIndex, exampleNames } = {}) {
  const problems = [];
  const text = String(p.text || '');
  if (!text.trim()) return ['empty paragraph'];
  if (p.kind === 'placeholder') return [];

  if (p.kind === 'experience') {
    const cited = (p.sources || []).map((id) => facts.byId[id]);
    if (!cited.length) problems.push('describes your experience without citing any of your activities');
    if (cited.some((a) => !a)) problems.push(`cites activities that do not exist (${(p.sources || []).filter((id) => !facts.byId[id]).join(', ')})`);
    const valid = cited.filter(Boolean);
    if (valid.length) {
      const weakest = Math.min(...valid.map((a) => ROLE_STRENGTH[a.role]));
      if (ROLE_STRENGTH[p.role] === undefined) problems.push('does not state your role');
      else if (ROLE_STRENGTH[p.role] > weakest) problems.push(`claims you ${p.role} an activity you recorded as ${valid.find((a) => ROLE_STRENGTH[a.role] === weakest).role}`);
      if (weakest <= ROLE_STRENGTH.observed && FIRST_PERSON_ACTION.test(text)) problems.push('says you carried out work you only observed or studied');
      const cw = new Set(valid.map((a) => a.week));
      for (const m of text.matchAll(/\bweek\s+(\d{1,2})\b/gi)) if (!facts.weeks.includes(Number(m[1])) || (!cw.has(Number(m[1])) && cw.size)) problems.push(`mentions week ${m[1]}, which is not in the cited records`);
      for (const n of text.match(/\b\d+(?:\.\d+)?\b/g) || []) {
        if (!facts.numbers.has(n) && !valid.some((a) => String(a.week) === n)) { problems.push(`contains the number ${n}, which is not in your records`); break; }
      }
      if (RESULT_CLAIM.test(text) && !valid.some((a) => RESULT_CLAIM.test(a.text))) problems.push('states a measured result that is not in your records');
    }
  }

  if (p.kind === 'organisation') {
    if (!String(facts.training.organisation_profile || '').trim()) problems.push('describes the organisation, but you gave no information about it');
    if (FIRST_PERSON_ACTION.test(text)) problems.push('mixes claims about you into the organisation description');
    for (const n of text.match(/\b\d+(?:\.\d+)?\b/g) || []) {
      if (!facts.numbers.has(n)) { problems.push(`contains the number ${n}, which is not in the organisation details you gave`); break; }
    }
  }

  if (p.kind === 'student_note') {
    const fields = (p.sources || []).map((s) => String(s).replace(/^field:/, ''));
    if (!fields.length) problems.push('does not say which of your notes it comes from');
    for (const f of fields) {
      if (!NOTE_FIELDS.includes(f)) problems.push(`refers to "${f}", which is not one of your notes`);
      else if (!String(facts.training[f] || '').trim()) problems.push(`describes your ${f.replace('_', ' ')}, but you did not write any`);
    }
    for (const n of text.match(/\b\d+(?:\.\d+)?\b/g) || []) {
      if (!facts.numbers.has(n)) { problems.push(`contains the number ${n}, which is not in your notes`); break; }
    }
  }

  if (!['experience', 'general', 'organisation', 'student_note'].includes(p.kind)) problems.push('has an unknown paragraph type');

  if (p.kind === 'general') {
    if (FIRST_PERSON.test(text)) problems.push('a general explanation must not make claims about you');
    if (RESULT_CLAIM.test(text)) problems.push('a general explanation must not state measured results');
  }

  for (const m of text.matchAll(CITATION)) {
    const ok = m[3]
      ? facts.references.some((r) => r.id === `r${m[3]}`)
      : facts.references.some((r) => r.text.toLowerCase().includes(m[1].trim().split(/\s|&/)[0].toLowerCase()) && r.text.includes(m[2].slice(0, 4)));
    if (!ok) problems.push(`cites "${m[0]}", which is not one of your references`);
  }

  if (sensitiveWarnings(text, '').length && !sensitiveWarnings(facts.sourceText, '').length) problems.push('contains personal or confidential details');

  for (const name of exampleNames || []) {
    if (text.toLowerCase().includes(name.toLowerCase())) { problems.push('mentions a name, organisation or place that is not in your records'); break; } // never quote it: the example is private
  }

  if (referenceIndex?.size) {
    const sh = shingles(text);
    let hits = 0;
    for (const s of sh) if (referenceIndex.has(s)) hits++;
    if (sh.size && hits / sh.size > 0.15) problems.push('copies wording from the reference document');
  }
  return problems;
}

/** Validate a drafted section; returns { paragraphs, issues } with invalid paragraphs marked. */
export function validateSection(paragraphs, facts, opts = {}) {
  const issues = [];
  const styleIssues = [];
  const checked = (paragraphs || []).map((p, i) => {
    const problems = checkParagraph(p, facts, opts);
    if (problems.length) issues.push({ index: i, problems });
    else if (p.kind !== 'placeholder') {
      const style = plainEnglishIssues(p.text);
      if (style.length) styleIssues.push({ index: i, problems: style });
    }
    return { ...p, problems };
  });
  // Accuracy problems are fatal (quarantined); readability problems only trigger the repair request.
  return { paragraphs: checked, issues, styleIssues };
}

/** Replace anything still invalid after the repair attempt with a visible placeholder. */
export function quarantine(paragraphs, sectionTitle) {
  const removed = [];
  const out = paragraphs.map((p) => {
    if (!p.problems?.length) { const clean = { ...p }; delete clean.problems; return clean; }
    removed.push({ section: sectionTitle, problems: p.problems });
    return { kind: 'placeholder', text: `Needs your input: a paragraph in "${sectionTitle}" was removed because it ${p.problems[0]}. Add this detail yourself if it is true.`, sources: [], role: 'none' };
  });
  return { paragraphs: out, removed };
}
