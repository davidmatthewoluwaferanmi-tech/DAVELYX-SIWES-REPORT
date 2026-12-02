// DAVELYX SIWES customer wizard. The server enforces every rule; this page only guides the student.
// Draft answers are kept in sessionStorage (this tab only, cleared when the tab closes) until saved.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const statusEl = $('#status');
const STEPS = [
  ['code', 'Code'], ['details', 'Details'], ['weeks', 'Weekly log'], ['extras', 'Format'], ['review', 'Review'], ['generate', 'Download'],
];
const ROLES = [['', 'Choose…'], ['performed', 'I performed it'], ['assisted', 'I assisted'], ['observed', 'I observed it'], ['learned', 'I learned it (theory)']];
const PRODUCT_NAME = { report: 'Technical Report', slides: 'Presentation Slides', bundle: 'Complete Bundle' };
const KIND_NAME = { report: 'Technical Report', slides: 'Presentation Slides' };
const DRAFT_KEY = 'davelyx_siwes_draft';
const MAX_SUPPORTING = 5;

const state = { step: 'code', session: null, order: null, files: [], jobs: [], warnings: [], weeks: [] };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const say = (msg, kind = '') => { statusEl.textContent = msg; statusEl.className = `app-status ${kind}`; };

async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  const res = await fetch(path, {
    method, credentials: 'same-origin',
    headers: { Accept: 'application/json', ...(json ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: json ? JSON.stringify(json) : body,
  });
  const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Something went wrong (${res.status}).`);
    Object.assign(err, { status: res.status, code: data.code, details: data.details });
    if (res.status === 401 && state.step !== 'code') { state.session = null; show('code'); }
    throw err;
  }
  return data;
}

// ---------- navigation ----------
function show(step) {
  state.step = step;
  for (const sec of $$('[data-step]')) sec.hidden = sec.dataset.step !== step;
  const idx = STEPS.findIndex(([k]) => k === step);
  $('#stepper').innerHTML = STEPS.map(([, label], i) => `<li class="${i < idx ? 'done' : i === idx ? 'current' : ''}" ${i === idx ? 'aria-current="step"' : ''}>${i + 1}. ${esc(label)}</li>`).join('');
  $('#end-session').hidden = !state.session;
  if (step === 'review') renderReview();
  if (step === 'generate') renderGenerate();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
const order = STEPS.map(([k]) => k);
$$('[data-next]').forEach((b) => b.addEventListener('click', () => {
  const next = order[order.indexOf(state.step) + 1];
  if (state.step === 'details' && !checkDetails()) return;
  if (state.step === 'weeks' && !checkWeeks()) return;
  saveDraft();
  show(next);
}));
$$('[data-back]').forEach((b) => b.addEventListener('click', () => { saveDraft(); show(order[order.indexOf(state.step) - 1]); }));

// ---------- step 1-3: code ----------
$('#code-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const product = form.product.value;
  if (!product) return say('Choose the product you bought.', 'error');
  if (form.code.value.trim().length < 20) return say('Enter the full access code.', 'error');
  const btn = $('button', form); btn.disabled = true; say('Checking your code…');
  try {
    await api('/api/session', { method: 'POST', json: { code: form.code.value, product } });
    form.code.value = '';
    await resume();
  } catch (error) { say(error.message, 'error'); }
  finally { btn.disabled = false; }
});

async function resume() {
  const data = await api('/api/order');
  state.session = { product: data.product, credits: data.credits, expiresAt: data.expiresAt };
  state.order = data.order; state.files = data.files; state.jobs = data.jobs;
  fillForms(loadDraft() || data.order);
  renderBanner(); renderTemplates();
  const hasOutputs = state.files.some((f) => f.kind.startsWith('output_'));
  say(`Code accepted: ${PRODUCT_NAME[data.product]}.`, 'ok');
  show(hasOutputs || data.order?.consent ? 'generate' : 'details');
}

function renderBanner() {
  const { product, credits, expiresAt } = state.session;
  const parts = [];
  if (credits.report.total) parts.push(`${credits.report.remaining} of ${credits.report.total} report generation${credits.report.total > 1 ? 's' : ''} left`);
  if (credits.slides.total) parts.push(`${credits.slides.remaining} of ${credits.slides.total} slide generation${credits.slides.total > 1 ? 's' : ''} left`);
  $('#code-banner').innerHTML = `<strong>${esc(PRODUCT_NAME[product])}</strong>: ${esc(parts.join(', '))}. This session lasts until ${esc(new Date(expiresAt).toLocaleString())}; you can come back any time with the same code to download your files again.`;
}

$('#end-session').addEventListener('click', async () => {
  await api('/api/session', { method: 'DELETE' }).catch(() => {});
  clearDraft();
  location.reload();
});

// ---------- step 4: details ----------
function setField(name, value) { const el = $(`[name="${name}"]`, $('#details-form')); if (el && value !== undefined && value !== null) el.value = value; }
function readDetails() {
  const out = { student: {}, training: {} };
  for (const el of $$('[name]', $('#details-form'))) { const [g, k] = el.name.split('.'); out[g][k] = el.value.trim(); }
  return out;
}
function checkDetails() {
  let ok = true;
  for (const el of $$('[required]', $('#details-form'))) {
    const bad = !el.value.trim();
    el.setAttribute('aria-invalid', String(bad));
    if (bad) ok = false;
  }
  const { training: t } = readDetails();
  if (t.start_date && t.end_date && t.end_date < t.start_date) { $('[name="training.end_date"]').setAttribute('aria-invalid', 'true'); say('The end date must be after the start date.', 'error'); return false; }
  if (!ok) say('Please fill in the highlighted fields.', 'error'); else say('');
  return ok;
}

// ---------- step 5: weeks ----------
function renderWeeks() {
  const box = $('#weeks');
  if (!state.weeks.length) state.weeks.push({ week: 1, dates: '', activities: [{ text: '', role: '' }] });
  box.innerHTML = state.weeks.map((w, wi) => `
    <div class="week-card" data-wi="${wi}">
      <div class="row-between"><strong>Week <input type="number" min="1" max="52" value="${esc(w.week)}" data-f="week" aria-label="Week number" style="width:80px;display:inline-block"></strong>
        <button class="btn small" type="button" data-remove-week>Remove week</button></div>
      <label>Dates (optional)<input data-f="dates" value="${esc(w.dates)}" maxlength="60" placeholder="e.g. 8–12 June 2026"></label>
      ${w.activities.map((a, ai) => `
        <div class="activity-row" data-ai="${ai}">
          <textarea data-a="text" rows="2" maxlength="1000" aria-label="Week ${esc(w.week)} activity ${ai + 1}" placeholder="What you did, the tools or equipment used, and what you learned">${esc(a.text)}</textarea>
          <select data-a="role" aria-label="Your role">${ROLES.map(([v, l]) => `<option value="${v}" ${a.role === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button class="btn small" type="button" data-remove-act aria-label="Remove activity">✕</button>
        </div>`).join('')}
      <button class="btn small" type="button" data-add-act>+ Add activity</button>
    </div>`).join('');
}
$('#weeks').addEventListener('input', (event) => {
  const card = event.target.closest('[data-wi]'); if (!card) return;
  const w = state.weeks[Number(card.dataset.wi)];
  if (event.target.dataset.f === 'week') w.week = Number(event.target.value);
  else if (event.target.dataset.f === 'dates') w.dates = event.target.value;
  else {
    const row = event.target.closest('[data-ai]');
    if (row) w.activities[Number(row.dataset.ai)][event.target.dataset.a] = event.target.value;
  }
});
$('#weeks').addEventListener('click', (event) => {
  const card = event.target.closest('[data-wi]'); if (!card) return;
  const w = state.weeks[Number(card.dataset.wi)];
  if (event.target.matches('[data-add-act]')) { if (w.activities.length < 25) w.activities.push({ text: '', role: '' }); }
  else if (event.target.matches('[data-remove-act]')) { w.activities.splice(Number(event.target.closest('[data-ai]').dataset.ai), 1); if (!w.activities.length) w.activities.push({ text: '', role: '' }); }
  else if (event.target.matches('[data-remove-week]')) { if (confirm(`Remove week ${w.week} and its activities?`)) state.weeks.splice(Number(card.dataset.wi), 1); }
  else return;
  renderWeeks();
});
$('#add-week').addEventListener('click', () => {
  if (state.weeks.length >= 52) return;
  const next = Math.max(0, ...state.weeks.map((w) => Number(w.week) || 0)) + 1;
  state.weeks.push({ week: next, dates: '', activities: [{ text: '', role: '' }] });
  renderWeeks();
});
function checkWeeks() {
  const filled = state.weeks.map((w) => ({ ...w, activities: w.activities.filter((a) => a.text.trim()) })).filter((w) => w.activities.length);
  if (!filled.length) { say('Add at least one week with an activity. We only write about what you actually did.', 'error'); return false; }
  const missing = filled.flatMap((w) => w.activities.filter((a) => !a.role).map(() => w.week));
  if (missing.length) { say(`Choose your role (performed, assisted, observed or learned) for every activity. Check week ${[...new Set(missing)].join(', ')}.`, 'error'); return false; }
  const nums = filled.map((w) => Number(w.week));
  if (new Set(nums).size !== nums.length) { say('Each week number can only appear once.', 'error'); return false; }
  state.weeks = filled.sort((a, b) => a.week - b.week);
  renderWeeks(); say('');
  return true;
}
$('#logbook-file').addEventListener('change', async (event) => {
  const file = event.target.files[0]; if (!file) return;
  say('Reading your logbook…');
  try {
    const { file: saved, draftWeeks } = await upload('logbook', file);
    if (!draftWeeks?.length) { say('We saved the file but could not find "Week 1", "Week 2"… headings in it. Please type your weeks below.', 'error'); return; }
    const hasContent = state.weeks.some((w) => w.activities.some((a) => a.text.trim()));
    if (hasContent && !confirm(`Replace the weeks you typed with ${draftWeeks.length} weeks found in "${saved.filename}"?`)) return;
    state.weeks = draftWeeks;
    renderWeeks();
    say(`Found ${draftWeeks.length} weeks. Check each activity and choose your role for every one.`, 'ok');
  } catch (error) { say(error.message, 'error'); }
  finally { event.target.value = ''; }
});

// ---------- step 6: templates ----------
async function upload(kind, file) {
  const result = await api(`/api/uploads?kind=${kind}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) } });
  const kept = state.files.filter((f) => f.kind !== kind);
  const same = kind === 'supporting_document' ? state.files.filter((f) => f.kind === kind).slice(-(MAX_SUPPORTING - 1)) : [];
  state.files = kept.concat(same, result.file);
  return result;
}
function inspectionHtml(f) {
  const i = f.inspection || {};
  const a = i.applied || {};
  const applied = [];
  if (a.pageWidthCm) applied.push(`Page size ${a.pageWidthCm} × ${a.pageHeightCm} cm`);
  if (a.marginsCm?.left) applied.push(`Margins: top ${a.marginsCm.top}, bottom ${a.marginsCm.bottom}, left ${a.marginsCm.left}, right ${a.marginsCm.right} cm`);
  if (a.font) applied.push(`Font: ${a.font}${a.fontSizePt ? `, ${a.fontSizePt} pt` : ''}`);
  if (a.headings?.length) applied.push(`${a.headings.length} headings used as the chapter/section structure`);
  if (a.headingFont || a.bodyFont) applied.push(`Fonts: ${[a.headingFont, a.bodyFont].filter(Boolean).join(' / ')}`);
  if (a.colors && Object.keys(a.colors).length) applied.push('Theme colours');
  if (a.slideTitles?.length) applied.push(`${a.slideTitles.length} slide titles used as the presentation outline`);
  return `<div class="notice"><strong>${esc(f.filename)}</strong>
    ${applied.length ? `<p class="small">We will apply: ${esc(applied.join('; '))}.</p>` : ''}
    ${i.unsupported?.length ? `<p class="small"><strong>Cannot be reproduced:</strong></p><ul class="small">${i.unsupported.map((u) => `<li>${esc(u)}</li>`).join('')}</ul>` : ''}
    <button class="btn small" type="button" data-remove-file="${esc(f.id)}">Remove</button></div>`;
}
function renderTemplates() {
  const p = state.session?.product;
  const slots = [];
  if (p !== 'slides') slots.push(['report_template', "My school's report format (Word .docx is best; a PDF is used for its headings only)", '.docx,.pdf']);
  if (p !== 'report') slots.push(['slides_template', "My school's slide format (PowerPoint .pptx)", '.pptx']);
  $('#template-slots').innerHTML = slots.map(([kind, label, accept]) => {
    const existing = state.files.find((f) => f.kind === kind);
    return `<div><label>${esc(label)}<input type="file" data-kind="${kind}" accept="${accept}"></label>${existing ? inspectionHtml(existing) : ''}</div>`;
  }).join('');
  renderMaterials();
}
function fileChip(f) {
  return `<div class="notice row-between"><span class="small"><strong>${esc(f.filename)}</strong></span><button class="btn small" type="button" data-remove-file="${esc(f.id)}">Remove</button></div>`;
}
function renderMaterials() {
  const p = state.session?.product;
  const instr = state.files.find((f) => f.kind === 'student_instructions');
  const support = state.files.filter((f) => f.kind === 'supporting_document');
  $('#material-slots').innerHTML = `
    <div><label>Or upload the instructions document (Word .docx or .txt)<input type="file" data-kind="student_instructions" accept=".docx,.txt"></label>${instr ? fileChip(instr) : ''}</div>
    <div><label>Supporting materials (optional, up to ${MAX_SUPPORTING} Word .docx or .txt files) <span class="hint">Your notes, organisation details or format instructions${p === 'slides' ? ', or your finished SIWES report so the slides match it' : ''}. Remove any patient or confidential information first.</span><input type="file" data-kind="supporting_document" accept=".docx,.txt"></label>${support.map(fileChip).join('')}</div>`;
}
for (const box of ['#template-slots', '#material-slots']) {
  $(box).addEventListener('change', async (event) => {
    const input = event.target.closest('input[type=file]'); if (!input?.files[0]) return;
    const isTemplate = input.dataset.kind.endsWith('_template');
    say(isTemplate ? 'Uploading and checking your format…' : 'Uploading your file…');
    try { await upload(input.dataset.kind, input.files[0]); renderTemplates(); say(isTemplate ? 'Format saved. See below what we can and cannot apply.' : 'File saved.', 'ok'); }
    catch (error) { say(error.message, 'error'); input.value = ''; }
  });
  $(box).addEventListener('click', async (event) => {
    const id = event.target.dataset.removeFile; if (!id) return;
    try { await api(`/api/uploads/${id}`, { method: 'DELETE' }); state.files = state.files.filter((f) => f.id !== id); renderTemplates(); }
    catch (error) { say(error.message, 'error'); }
  });
}

// ---------- step 7: review ----------
function collectOrder() {
  const d = readDetails();
  const ex = $('#extras-form');
  return {
    ...d, weeks: state.weeks,
    references: $('#references-form').references.value.split('\n').map((s) => s.trim()).filter(Boolean),
    instructions: ex.instructions.value.trim(),
    consent: $('#consent-form').consent.checked,
  };
}
function renderReview() {
  const o = collectOrder();
  const row = (k, v) => (v ? `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>` : '');
  const roleLabel = Object.fromEntries(ROLES);
  $('#review').innerHTML = [
    row('Student', `${o.student.full_name} (${o.student.matric_no})`),
    row('Institution', [o.student.institution, o.student.faculty, o.student.department, o.student.programme, o.student.level, o.student.session].filter(Boolean).join(', ')),
    row('Placement', `${o.training.type} at ${o.training.organisation}, ${o.training.location}${o.training.unit ? ` (${o.training.unit})` : ''}`),
    row('Period', `${o.training.start_date} to ${o.training.end_date}`),
    row('Industry supervisor', o.training.supervisor_name ? `${o.training.supervisor_name}${o.training.supervisor_position ? `, ${o.training.supervisor_position}` : ''}` : 'Not given (a blank will be left)'),
    `<dt>Weekly activities</dt><dd>${o.weeks.map((w) => `<p><strong>Week ${esc(w.week)}</strong>${w.dates ? ` (${esc(w.dates)})` : ''}</p><ul>${w.activities.map((a) => `<li>${esc(a.text)} <em class="small">(${esc(roleLabel[a.role] || '')})</em></li>`).join('')}</ul>`).join('')}</dd>`,
    row('References', o.references.length ? `${o.references.length} supplied` : 'None (none will be invented)'),
    row('Tools used', o.training.tools_used),
    row('Challenges', o.training.challenges),
    row('Solutions', o.training.solutions),
    row('Your contribution', o.training.contribution),
    row('Format', state.files.filter((f) => f.kind.endsWith('_template')).map((f) => f.filename).join(', ') || 'DAVELYX default format'),
    row('Lecturer instructions', [o.instructions ? 'typed instructions' : '', ...state.files.filter((f) => f.kind === 'student_instructions').map((f) => f.filename)].filter(Boolean).join(', ')),
    row('Supporting materials', state.files.filter((f) => f.kind === 'supporting_document').map((f) => f.filename).join(', ')),
  ].join('');
  $('#review-warnings').innerHTML = state.warnings.length ? `<div class="notice"><strong>Please check:</strong><ul>${state.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '';
}
$('#confirm-order').addEventListener('click', async () => {
  const o = collectOrder();
  if (!o.consent) return say('Tick the confirmation box to continue.', 'error');
  const btn = $('#confirm-order'); btn.disabled = true; say('Saving your details…');
  try {
    const { order: saved, warnings } = await api('/api/order', { method: 'PUT', json: o });
    state.order = saved; state.warnings = warnings;
    if (warnings.length && !confirm(`Please review these notes before continuing:\n\n• ${warnings.join('\n• ')}\n\nContinue anyway?`)) { renderReview(); return; }
    clearDraft();
    say('Details saved.', 'ok');
    show('generate');
  } catch (error) {
    if (error.details) say(`${error.message} ${error.details.slice(0, 4).map((d) => d.message).join(' ')}`, 'error');
    else say(error.message, 'error');
  } finally { btn.disabled = false; }
});

// ---------- step 8-9: generate and download ----------
function kindsFor(product) { return product === 'bundle' ? ['report', 'slides'] : [product]; }
/** What the latest finished job of each kind could not fill in or copy, so the student knows what to check. */
function jobNotes() {
  const latest = {};
  for (const j of state.jobs || []) if (j.status === 'succeeded' && !latest[j.kind] && j.validation) latest[j.kind] = j.validation;
  return Object.entries(latest).map(([kind, v]) => {
    const items = [];
    if (v.placeholders) items.push(`${v.placeholders} place${v.placeholders === 1 ? '' : 's'} marked "Needs your input" (highlighted in the Word file). Fill these in before you submit.`);
    for (const n of v.formatNotes || []) items.push(n);
    if (v.removed) items.push(`${v.removed} sentence${v.removed === 1 ? ' was' : 's were'} left out because they could not be checked against your records.`);
    return items.length ? `<div class="notice"><strong>Notes on your ${esc(KIND_NAME[kind] || kind)}:</strong><ul class="small">${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>` : '';
  }).join('');
}
const OUTPUT_LABEL = { output_docx: 'Word document (.docx)', output_pdf: 'PDF (.pdf)', output_pptx: 'PowerPoint (.pptx)' };
function renderGenerate() {
  if (!state.session) return;
  const credits = state.session.credits;
  $('#generate-panel').innerHTML = kindsFor(state.session.product).map((kind) => {
    const c = credits[kind];
    const done = state.files.some((f) => f.kind === (kind === 'report' ? 'output_docx' : 'output_pptx'));
    return `<div class="row-between notice"><span><strong>${KIND_NAME[kind]}</strong><br><span class="small">${c.remaining} generation${c.remaining === 1 ? '' : 's'} left${done ? ' · already generated: downloads below never use a credit' : ''}</span></span>
      <button class="btn btn-gold" type="button" data-generate="${kind}" ${c.remaining < 1 || !state.order?.consent ? 'disabled' : ''}>${done ? 'Generate again' : 'Generate'}</button></div>`;
  }).join('') + (state.order?.consent ? '' : '<p class="muted">Confirm your details on the Review step first.</p>') + jobNotes();
  renderDownloads();
}
function renderDownloads() {
  const outputs = state.files.filter((f) => f.kind.startsWith('output_'));
  $('#downloads').innerHTML = outputs.length
    ? `<h3>Your documents</h3>${outputs.map((f) => `<a class="btn" href="/api/files/${esc(f.id)}" download>${esc(OUTPUT_LABEL[f.kind] || f.filename)}: ${esc(f.filename)}</a>`).join('')}<p class="muted small">Downloading again never uses a credit. Files are kept for 30 days.</p>`
    : '';
}
$('#generate-panel').addEventListener('click', async (event) => {
  const kind = event.target.dataset.generate; if (!kind) return;
  if (!confirm(`Generate your ${KIND_NAME[kind]} now? This uses 1 ${kind === 'report' ? 'report' : 'slide'} generation from your code (it is returned automatically if generation fails).`)) return;
  $$('[data-generate]').forEach((b) => { b.disabled = true; });
  $('#progress').hidden = false;
  try {
    let { job } = await api('/api/jobs', { method: 'POST', json: { kind } });
    while (job.status === 'queued' || job.status === 'running') {
      progress(job);
      ({ job } = await api(`/api/jobs/${job.id}/run`, { method: 'POST', json: {} }));
    }
    progress(job);
    if (job.status === 'failed') say(`Generation failed: ${job.error || 'please try again'}. Your credit has been returned.`, 'error');
    else say(`${KIND_NAME[kind]} ready. Download your files below.`, 'ok');
  } catch (error) { say(error.message, 'error'); }
  finally {
    await resume().catch(() => {});
    show('generate');
    $('#progress').hidden = true;
  }
});
const STAGE_TEXT = { queued: 'Starting…', facts: 'Checking your records…', plan: 'Planning the structure…', draft: 'Writing sections…', validate: 'Checking every statement against your records…', render: 'Formatting your files…', done: 'Done' };
function progress(job) {
  $('#progress-label').textContent = `${STAGE_TEXT[job.stage?.split(':')[0]] || 'Working…'}${job.stage?.includes(':') ? ` (${job.stage.split(':')[1]})` : ''}`;
  $('#progress-bar').style.width = `${Math.round((job.progress || 0) * 100)}%`;
}

// ---------- drafts (this tab only) ----------
function fillForms(o) {
  if (!o) { renderWeeks(); return; }
  for (const [g, obj] of [['student', o.student], ['training', o.training]]) for (const [k, v] of Object.entries(obj || {})) setField(`${g}.${k}`, v);
  state.weeks = (o.weeks || []).map((w) => ({ week: w.week, dates: w.dates || '', activities: (w.activities || []).map((a) => ({ text: a.text, role: a.role })) }));
  const ex = $('#extras-form');
  $('#references-form').references.value = (o.references || []).join('\n');
  ex.instructions.value = o.instructions || '';
  renderWeeks();
}
function saveDraft() {
  if (!state.session) return;
  try { const draft = collectOrder(); delete draft.consent; sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); } catch { /* storage unavailable */ }
}
function loadDraft() { try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); } catch { return null; } }
function clearDraft() { try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ } }

// Resume an existing session (e.g. after a refresh) without asking for the code again.
show('code');
api('/api/session').then(() => resume()).catch(() => { renderWeeks(); });
