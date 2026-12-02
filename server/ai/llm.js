// Language-model adapters. The pipeline only depends on:
//   llm.complete({ name, system, user, schema }) -> { data, usage: { input, output }, model }
// - openaiLlm: real OpenAI Chat Completions with strict JSON-schema structured output (server only).
// - offlineLlm: deterministic drafting from the student's own records. No network, no cost.
//   Used by tests and for local demonstrations; its output is plain but honest.
import { AppError } from '../errors.js';

export class TransientAiError extends Error {}

export function openaiLlm({ apiKey, model, fetchImpl = fetch, timeoutMs = 90000 }) {
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured');
  if (!model) throw new Error('OPENAI_MODEL is not configured');
  return {
    model,
    async complete({ name, system, user, schema }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res;
      try {
        res = await fetchImpl('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          signal: controller.signal,
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
            response_format: { type: 'json_schema', json_schema: { name, schema, strict: true } },
          }),
        });
      } catch (error) {
        throw new TransientAiError(error.name === 'AbortError' ? 'The AI service timed out' : 'Could not reach the AI service');
      } finally { clearTimeout(timer); }
      const body = await res.json().catch(() => ({}));
      if (res.status === 429 || res.status >= 500) throw new TransientAiError(`AI service busy (${res.status})`);
      if (!res.ok) throw new AppError(502, 'AI_ERROR', `AI request rejected (${res.status}): ${String(body?.error?.message || '').slice(0, 200)}`);
      const choice = body.choices?.[0];
      if (choice?.message?.refusal) throw new AppError(502, 'AI_REFUSED', 'The AI declined to write this section.');
      if (choice?.finish_reason === 'length') throw new TransientAiError('The AI response was cut off');
      let data;
      try { data = JSON.parse(choice?.message?.content || ''); }
      catch { throw new TransientAiError('The AI returned an unreadable response'); }
      return { data, model: body.model || model, usage: { input: body.usage?.prompt_tokens || 0, output: body.usage?.completion_tokens || 0 } };
    },
  };
}

// ---------- Offline drafting (deterministic, from the student's own words) ----------
// Simple, honest wording for each role (ND1 level). The activity text stays in the student's words.
const LEAD = { performed: 'I did this task myself', assisted: 'I helped with this task', observed: 'I watched this being done', learned: 'I learned about this' };
const BULLET = { performed: 'Did', assisted: 'Helped with', observed: 'Watched', learned: 'Learned about' };
const lowerFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const trimStop = (s) => s.replace(/[.\s]+$/, '');

// Accurate general text that needs no student facts.
const GENERAL = {
  'general:siwes_background': [
    'The Student Industrial Work Experience Scheme (SIWES) is a training programme for students in Nigerian universities, polytechnics and colleges of education. It is managed by the Industrial Training Fund (ITF).',
    'In school, students learn a lot in the classroom. But knowing something in class is not the same as doing it at work. SIWES helps to close this gap. It places students in real workplaces, where they see how work is done and take part in it.',
  ],
  'general:siwes_objectives': [
    'SIWES has a few main objectives. It lets students see how work is done in a real workplace. It helps them use what they learned in class. It helps them learn skills they can use in a job. It lets them use tools and equipment that their school may not have. It also prepares them for work after school.',
  ],
  safety: ['Every workplace has rules that keep people safe and help work go well. Workers are expected to come on time, follow instructions, keep private information private and use protective equipment where it is needed.'],
  recommendations: [
    'The training organisation should keep giving students clear tasks and regular guidance. The institution should prepare students before they start their training. The SIWES Directorate and the ITF should continue to visit and support students during their placement. Future SIWES students should come to work on time, ask questions and write in their logbook every day.',
  ],
};
const NOTE_FIELD = { tools: 'tools_used', challenges: 'challenges', solutions: 'solutions', contribution: 'contribution' };

export function offlineLlm() {
  return {
    model: 'offline-drafter',
    async complete({ name, user }) {
      const repairAt = user.indexOf('\n\nYOUR PREVIOUS ANSWER');
      const req = JSON.parse(user.slice(user.indexOf('{'), repairAt > 0 ? repairAt : undefined));
      if (name === 'report_section') {
        const key = req.section.purpose_key;
        const acts = req.relevant_activities || [];
        const paragraphs = [];
        for (const text of GENERAL[key] || []) paragraphs.push({ kind: 'general', text, sources: [], role: 'none' });
        const note = NOTE_FIELD[key] && req.facts?.training?.[NOTE_FIELD[key]];
        if (note) paragraphs.push({ kind: 'student_note', text: trimStop(note) + '.', sources: [`field:${NOTE_FIELD[key]}`], role: 'none' });
        if (key !== 'recommendations' && !GENERAL[key]) {
          for (const a of acts) paragraphs.push({ kind: 'experience', text: `In week ${a.week}, ${LEAD[a.role]}: ${lowerFirst(trimStop(a.text))}.`, sources: [a.id], role: a.role });
        }
        if (!paragraphs.length) paragraphs.push({ kind: 'placeholder', text: `Needs your input: add details for "${req.section.title}".`, sources: [], role: 'none' });
        return { data: { paragraphs }, model: 'offline-drafter', usage: { input: 0, output: 0 } };
      }
      if (name === 'slides_outline') {
        const slides = (req.sections || []).slice(0, 12).map((s) => ({
          title: s.title.slice(0, 60),
          bullets: (s.activities || []).slice(0, 5).map((a) => ({ text: `${BULLET[a.role]}: ${lowerFirst(trimStop(a.text))}`.slice(0, 120), sources: [a.id], role: a.role })),
          notes: '',
        })).filter((s) => s.bullets.length);
        return { data: { slides }, model: 'offline-drafter', usage: { input: 0, output: 0 } };
      }
      throw new Error(`offline drafter: unknown request ${name}`);
    },
  };
}

/** Estimated cost from admin-configured prices (USD per 1M tokens). Unknown prices give 0. */
export function estimateCost(usage, { inputPerM = 0, outputPerM = 0 } = {}) {
  return Math.round(((usage.input * inputPerM + usage.output * outputPerM) / 1e6) * 10000) / 10000;
}
