// Server-side validation of the student's submission. The browser validates too, but only this counts.
import { AppError } from './errors.js';

export const CONSENT_VERSION = '2026-12-v1';
export const ROLES = ['performed', 'assisted', 'observed', 'learned'];
export const ROLE_LABEL = { performed: 'Performed', assisted: 'Assisted with', observed: 'Observed', learned: 'Learned (theory)' };
const MAX_WEEKS = 52;
const MAX_ACTIVITIES = 25;

// eslint-disable-next-line no-control-regex -- deliberately strips control characters
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

function field(errors, obj, key, label, { min = 0, max = 200, required = false } = {}) {
  const value = clean(obj?.[key], max);
  if (required && value.length < Math.max(min, 1)) errors.push({ field: key, message: `${label} is required.` });
  else if (value && value.length < min) errors.push({ field: key, message: `${label} looks too short.` });
  return value;
}

// Wording that suggests confidential patient or client data. These produce warnings the student
// must acknowledge; they are not proof of a problem.
const SENSITIVE = [
  [/\b(patient|client)\s*(name|no\.?|number|id)\b/i, 'mentions a patient or client name/number'],
  [/\b(hospital|folder|case|record)\s*(no\.?|number)\s*[:#]?\s*\w*\d/i, 'contains what looks like a hospital/case number'],
  [/\bMRN\b|\bmedical record\b/i, 'mentions a medical record'],
  [/\b(diagnos(ed|is)|HIV|positive for)\b.*\b(Mr|Mrs|Miss|Ms|Master|Baby)\.?\s+[A-Z][a-z]+/, 'links a diagnosis to a named person'],
  [/\b(?:\+?234|0)[789][01]\d{8}\b/, 'contains a phone number'],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, 'contains an email address'],
];

export function sensitiveWarnings(text, where) {
  const out = [];
  for (const [re, why] of SENSITIVE) if (re.test(text)) out.push(`${where} ${why}. Remove personal details of patients, clients or staff unless they are essential.`);
  return out;
}

export function validateOrder(input, { product }) {
  const errors = [];
  const warnings = [];
  const s = input?.student || {};
  const t = input?.training || {};

  const student = {
    full_name: field(errors, s, 'full_name', 'Full name', { min: 3, max: 120, required: true }),
    matric_no: field(errors, s, 'matric_no', 'Matriculation number', { min: 2, max: 40, required: true }),
    institution: field(errors, s, 'institution', 'Institution', { min: 3, max: 160, required: true }),
    faculty: field(errors, s, 'faculty', 'Faculty/School', { max: 120 }),
    department: field(errors, s, 'department', 'Department', { min: 2, max: 120, required: true }),
    programme: field(errors, s, 'programme', 'Course/programme', { max: 120 }),
    level: field(errors, s, 'level', 'Level', { max: 40 }),
    session: field(errors, s, 'session', 'Academic session', { max: 40 }),
  };
  const training = {
    type: ['SIWES', 'IT', 'Internship', 'Industrial Attachment'].includes(t.type) ? t.type : 'SIWES',
    organisation: field(errors, t, 'organisation', 'Organisation name', { min: 2, max: 160, required: true }),
    location: field(errors, t, 'location', 'Organisation address/location', { min: 2, max: 200, required: true }),
    unit: field(errors, t, 'unit', 'Department/unit', { max: 120 }),
    sector: field(errors, t, 'sector', 'Industry/sector', { max: 120 }),
    organisation_profile: field(errors, t, 'organisation_profile', 'About the organisation', { max: 2000 }),
    supervisor_name: field(errors, t, 'supervisor_name', 'Industry supervisor', { max: 120 }),
    supervisor_position: field(errors, t, 'supervisor_position', 'Supervisor position', { max: 120 }),
    // Optional, in the student's own words. Empty fields become clearly marked "Needs your input" notes.
    tools_used: field(errors, t, 'tools_used', 'Tools, equipment and software you used', { max: 1500 }),
    challenges: field(errors, t, 'challenges', 'Challenges you faced', { max: 1500 }),
    solutions: field(errors, t, 'solutions', 'How you handled the challenges', { max: 1500 }),
    contribution: field(errors, t, 'contribution', 'Your contribution to the organisation', { max: 1500 }),
    start_date: clean(t.start_date, 10),
    end_date: clean(t.end_date, 10),
  };
  if (!isDate(training.start_date)) errors.push({ field: 'start_date', message: 'Start date is required.' });
  if (!isDate(training.end_date)) errors.push({ field: 'end_date', message: 'End date is required.' });
  if (isDate(training.start_date) && isDate(training.end_date)) {
    const days = (Date.parse(training.end_date) - Date.parse(training.start_date)) / 864e5;
    if (days < 0) errors.push({ field: 'end_date', message: 'End date must be after the start date.' });
    if (days > 400) errors.push({ field: 'end_date', message: 'Training period cannot exceed about one year.' });
  }

  const rawWeeks = Array.isArray(input?.weeks) ? input.weeks.slice(0, MAX_WEEKS + 1) : [];
  if (rawWeeks.length === 0) errors.push({ field: 'weeks', message: 'Add at least one week of activities. We only write about what you actually did.' });
  if (rawWeeks.length > MAX_WEEKS) errors.push({ field: 'weeks', message: `At most ${MAX_WEEKS} weeks are allowed.` });
  const seen = new Set();
  const weeks = rawWeeks.slice(0, MAX_WEEKS).map((w, wi) => {
    const number = Number(w?.week);
    if (!Number.isInteger(number) || number < 1 || number > MAX_WEEKS) errors.push({ field: `weeks.${wi}.week`, message: `Week ${wi + 1}: week number must be 1–${MAX_WEEKS}.` });
    else if (seen.has(number)) errors.push({ field: `weeks.${wi}.week`, message: `Week ${number} appears twice.` });
    seen.add(number);
    const acts = (Array.isArray(w?.activities) ? w.activities : []).slice(0, MAX_ACTIVITIES + 1);
    if (acts.length > MAX_ACTIVITIES) errors.push({ field: `weeks.${wi}.activities`, message: `Week ${number}: at most ${MAX_ACTIVITIES} activities.` });
    const activities = acts.slice(0, MAX_ACTIVITIES).map((a, ai) => {
      const text = clean(a?.text, 1000);
      if (text.length < 3) errors.push({ field: `weeks.${wi}.activities.${ai}.text`, message: `Week ${number}, activity ${ai + 1}: describe the activity.` });
      if (!ROLES.includes(a?.role)) errors.push({ field: `weeks.${wi}.activities.${ai}.role`, message: `Week ${number}, activity ${ai + 1}: choose whether you performed, assisted, observed or learned it.` });
      return { id: `w${number}a${ai + 1}`, text, role: ROLES.includes(a?.role) ? a.role : 'observed' };
    });
    if (activities.length === 0) errors.push({ field: `weeks.${wi}.activities`, message: `Week ${number}: add at least one activity.` });
    return { week: number, dates: clean(w?.dates, 60), activities };
  }).sort((a, b) => a.week - b.week);

  const references = (Array.isArray(input?.references) ? input.references : []).slice(0, 40).map((r) => clean(r, 400)).filter((r) => r.length >= 5);
  const instructions = clean(input?.instructions, 4000);

  if (input?.consent !== true) errors.push({ field: 'consent', message: 'Please confirm the privacy statement to continue.' });

  for (const w of weeks) for (const a of w.activities) warnings.push(...sensitiveWarnings(a.text, `Week ${w.week}, activity "${a.text.slice(0, 40)}…"`));
  warnings.push(...sensitiveWarnings(training.organisation_profile, 'About the organisation'));
  for (const [k, label] of [['challenges', 'Challenges'], ['solutions', 'How you handled the challenges'], ['contribution', 'Your contribution']]) warnings.push(...sensitiveWarnings(training[k], label));
  warnings.push(...sensitiveWarnings(instructions, 'Your instructions'));
  if (!training.supervisor_name) warnings.push('No industry supervisor name given: the report will leave a clearly marked blank for it.');
  if (references.length === 0 && product !== 'slides') warnings.push('No references supplied: the report will not invent any. Add the books, manuals or websites you actually used if your institution requires references.');

  if (errors.length) {
    const err = new AppError(422, 'INVALID_ORDER', 'Please correct the highlighted details.');
    err.details = errors;
    throw err;
  }
  return { order: { student, training, weeks, references, instructions }, warnings: [...new Set(warnings)] };
}

export const IDENTITY_FIELDS = ['full_name', 'matric_no', 'institution'];
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export function identityChanged(before, after) {
  return IDENTITY_FIELDS.some((k) => norm(before?.[k]) !== norm(after?.[k]));
}
