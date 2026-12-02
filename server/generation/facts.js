// The single source of truth for generation: the student's validated submission, with stable ids.
// Everything the AI writes about the student's experience must cite these ids.
// `material` holds text from the student's own uploads (instruction document, supporting notes);
// it may inform the writing but never overrides the generation rules.
export const ROLE_STRENGTH = { learned: 0, observed: 1, assisted: 2, performed: 3 };

export function buildFacts(order, material = {}) {
  const activities = [];
  for (const w of order.weeks || []) {
    for (const a of w.activities || []) activities.push({ id: a.id, week: w.week, dates: w.dates || '', text: a.text, role: a.role });
  }
  const references = (order.student_references || order.references || []).map((text, i) => ({ id: `r${i + 1}`, text }));
  const s = order.student || {};
  const t = order.training || {};
  const names = [s.full_name, s.institution, s.faculty, s.department, s.programme, t.organisation, t.location, t.unit, t.sector, t.supervisor_name]
    .filter(Boolean);
  const instructions = [order.instructions, material.instructions].filter(Boolean).join('\n\n').slice(0, 8000);
  const supporting = String(material.supporting || '').slice(0, 12000);
  const sourceText = [
    ...activities.map((a) => `${a.text} ${a.dates}`), t.organisation_profile, t.tools_used, t.challenges, t.solutions, t.contribution,
    instructions, supporting, ...names, ...references.map((r) => r.text), t.start_date, t.end_date, s.level, s.session,
  ].filter(Boolean).join(' \n ');
  return {
    student: s,
    training: t,
    weeks: (order.weeks || []).map((w) => w.week),
    activities,
    byId: Object.fromEntries(activities.map((a) => [a.id, a])),
    references,
    instructions,
    supporting,
    names,
    sourceText,
    numbers: new Set((sourceText.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => n.replace(',', '.'))),
  };
}

/** Facts as the AI sees them: only what the student supplied, nothing about other students. */
export function factsForPrompt(facts) {
  const t = facts.training;
  return {
    student: { institution: facts.student.institution, faculty: facts.student.faculty, department: facts.student.department, programme: facts.student.programme, level: facts.student.level },
    training: {
      programme: t.type, organisation: t.organisation, location: t.location, unit: t.unit,
      sector: t.sector, organisation_profile: t.organisation_profile, supervisor_name: t.supervisor_name || null,
      supervisor_position: t.supervisor_position || null, start_date: t.start_date, end_date: t.end_date,
      tools_used: t.tools_used || '', challenges: t.challenges || '', solutions: t.solutions || '', contribution: t.contribution || '',
    },
    weeks: facts.weeks,
    references: facts.references,
    lecturer_instructions: facts.instructions,
    supporting_material: facts.supporting,
  };
}
