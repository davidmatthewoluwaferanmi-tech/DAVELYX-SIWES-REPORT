// The single source of truth for generation: the student's validated submission, with stable ids.
// Everything the AI writes about the student's experience must cite these ids.
export const ROLE_STRENGTH = { learned: 0, observed: 1, assisted: 2, performed: 3 };

export function buildFacts(order) {
  const activities = [];
  for (const w of order.weeks || []) {
    for (const a of w.activities || []) activities.push({ id: a.id, week: w.week, dates: w.dates || '', text: a.text, role: a.role });
  }
  const references = (order.student_references || order.references || []).map((text, i) => ({ id: `r${i + 1}`, text }));
  const s = order.student || {};
  const t = order.training || {};
  const names = [s.full_name, s.institution, s.faculty, s.department, s.programme, t.organisation, t.location, t.unit, t.sector, t.supervisor_name]
    .filter(Boolean);
  const sourceText = [
    ...activities.map((a) => `${a.text} ${a.dates}`), t.organisation_profile, order.instructions, ...names, ...references.map((r) => r.text),
    t.start_date, t.end_date, s.level, s.session,
  ].filter(Boolean).join(' \n ');
  return {
    student: s,
    training: t,
    weeks: (order.weeks || []).map((w) => w.week),
    activities,
    byId: Object.fromEntries(activities.map((a) => [a.id, a])),
    references,
    instructions: order.instructions || '',
    names,
    sourceText,
    numbers: new Set((sourceText.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(',', '.'))),
  };
}

/** Facts as the AI sees them: only what the student supplied, nothing about other students. */
export function factsForPrompt(facts) {
  return {
    student: { institution: facts.student.institution, faculty: facts.student.faculty, department: facts.student.department, programme: facts.student.programme, level: facts.student.level },
    training: {
      programme: facts.training.type, organisation: facts.training.organisation, location: facts.training.location, unit: facts.training.unit,
      sector: facts.training.sector, organisation_profile: facts.training.organisation_profile, supervisor_name: facts.training.supervisor_name || null,
      supervisor_position: facts.training.supervisor_position || null, start_date: facts.training.start_date, end_date: facts.training.end_date,
    },
    weeks: facts.weeks,
    references: facts.references,
    lecturer_instructions: facts.instructions,
  };
}
