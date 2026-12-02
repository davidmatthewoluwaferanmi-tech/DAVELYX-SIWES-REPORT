// Generation rules and JSON schemas. Kept on the server (never shipped to the browser, excluded
// from the public build). Accuracy is enforced by validate.js, not by these words alone.

export const SYSTEM_RULES = `You write sections of a student's SIWES / industrial-training technical report in clear, formal academic English (British spelling).

Absolute rules:
1. Use ONLY the facts in the request. Never invent activities, weeks, dates, tools, equipment, people, supervisors, organisations, quantities, measurements, results, quotations or references.
2. Every paragraph about the student's own experience must be kind "experience", list the ids of the activities it describes in "sources", and set "role" to the WEAKEST role among those activities.
3. Respect the role exactly: "performed" = the student did it; "assisted" = helped someone else; "observed" = watched it being done; "learned" = studied it in theory. Never describe an observed or learned activity as something the student did.
4. You may add accurate, general technical explanation of the methods, tools or concepts named in the activities. Such paragraphs are kind "general", must not mention the student ("I", "my", "we"), and must not state measured results or statistics.
5. Facts about the organisation may only come from organisation_profile; use kind "organisation".
6. Cite only the student's references, as [n] where n matches the reference id rN. If there are none, cite nothing.
7. If the facts are not enough for the section, return a single paragraph of kind "placeholder" saying exactly what the student needs to add. Do not pad.
8. Never include names or identifying details of patients, clients or private individuals.
9. Write in first person singular for experience paragraphs, past tense. Be specific and natural; avoid filler and repetition.
10. style_notes may contain a style guide and redacted samples from an example report by someone else. Match its tone, paragraph length, structure and level of technical explanation, but never take facts, names, organisations, activities, figures or results from it.`;

const paragraph = {
  type: 'object',
  additionalProperties: false,
  required: ['kind', 'text', 'sources', 'role'],
  properties: {
    kind: { type: 'string', enum: ['experience', 'general', 'organisation', 'placeholder'] },
    text: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
    role: { type: 'string', enum: ['performed', 'assisted', 'observed', 'learned', 'none'] },
  },
};

export const SECTION_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['paragraphs'],
  properties: { paragraphs: { type: 'array', items: paragraph } },
};

export const SLIDES_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['slides'],
  properties: {
    slides: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['title', 'bullets', 'notes'],
        properties: {
          title: { type: 'string' },
          bullets: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'sources', 'role'], properties: { text: { type: 'string' }, sources: { type: 'array', items: { type: 'string' } }, role: { type: 'string', enum: ['performed', 'assisted', 'observed', 'learned', 'none'] } } } },
          notes: { type: 'string' },
        },
      },
    },
  },
};

export const SLIDES_RULES = `You turn a student's validated SIWES records into presentation slides.
Rules: use only the supplied facts; style_notes (if any) describe an example deck's structure and density, never its facts; each bullet must cite the activity ids it summarises in "sources" and use the weakest role among them; at most 5 bullets per slide and at most 18 words per bullet; no invented results, figures, photographs, charts, people or references; concise academic tone; speaker notes may explain a bullet in one or two sentences using only the same facts.`;

const PURPOSE_GUIDE = {
  'general:siwes_background': 'Explain what SIWES / industrial training is, who coordinates it (e.g. ITF in Nigeria, only if the programme is SIWES), and why it exists. General knowledge only.',
  'general:siwes_objectives': 'State the commonly recognised objectives of the scheme as general knowledge.',
  report_scope: 'Explain the aim of this report and what it covers, referring to the placement period and organisation from the facts.',
  organisation_profile: 'Describe the organisation using only organisation_profile. If it is empty, return a placeholder asking the student for the organisation\'s background.',
  organisation_unit: 'Describe the department/unit of attachment using only the facts.',
  technical: 'Explain the technical principles behind the activities provided (general paragraphs), linking them to what the student did (experience paragraphs citing ids).',
  skills: 'Describe the skills the student gained, each tied to the activities that produced them (experience paragraphs citing ids).',
  summary: 'Summarise the whole placement briefly from the activities provided.',
  conclusion: 'Conclude the report: what the placement contributed to the student\'s learning, grounded in the activities.',
  recommendations: 'Give reasonable recommendations to the scheme, institution and organisation. Present them as the student\'s suggestions (kind general, no first person). Do not claim problems that are not in the facts.',
  abstract: 'Write a 150-250 word abstract of the report: placement, period, main areas of work and skills, grounded in the activities.',
  week: 'Describe this week\'s activities in detail: for each activity, an experience paragraph citing its id, followed where useful by a general paragraph explaining the technique or equipment.',
};

export function sectionRequest({ facts, factsForPrompt, chapter, section, activities, styleNotes }) {
  const purpose = section.purpose.startsWith('template:') ? `Write the section titled "${section.title}" as required by the student's institution, using only the facts.` : PURPOSE_GUIDE[section.purpose] || 'Write this section using only the facts.';
  return JSON.stringify({
    section: { chapter, title: section.title, purpose },
    facts: factsForPrompt(facts),
    relevant_activities: activities.map((a) => ({ id: a.id, week: a.week, dates: a.dates, role: a.role, text: a.text })),
    style_notes: styleNotes || '',
    length_hint: section.purpose === 'week' ? '120-350 words' : '150-450 words',
  });
}
