// DAVELYX SIWES administrator dashboard. All permissions are enforced by the server;
// this page only holds the administrator's short-lived access token in memory.
import { codesToCsv } from './siwes-csv.js';

const $ = (id) => document.getElementById(id);
const status = $('admin-status');
let accessToken = null;
let supabase = null;
let lastBatch = null;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const say = (msg, kind = '') => { status.textContent = msg; status.className = `app-status ${kind}`; };
const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const PRODUCT = { report: 'Technical Report', slides: 'Slides', bundle: 'Bundle' };

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${accessToken}`, ...options.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.code = data.code; err.status = res.status;
    throw err;
  }
  return data;
}

async function loadSupabase() {
  if (!supabase) ({ supabase } = await import('./supabase.js'));
  return supabase;
}

// ---- Sign-in (Supabase password + TOTP two-factor) ----
$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  say('Signing in…');
  try {
    const sb = await loadSupabase();
    const { data, error } = await sb.auth.signInWithPassword({ email: form.email.value.trim(), password: form.password.value });
    if (error) throw error;
    accessToken = data.session.access_token;
    await stepUpMfa(sb);
  } catch (error) { say(error.message || 'Sign-in failed.', 'error'); }
});

async function stepUpMfa(sb) {
  const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aal?.currentLevel === 'aal2') { accessToken = (await sb.auth.getSession()).data.session.access_token; return enter(); }
  const { data: factors } = await sb.auth.mfa.listFactors();
  let factor = factors?.totp?.find((f) => f.status === 'verified');
  $('login-form').hidden = true;
  $('mfa-form').hidden = false;
  if (!factor) {
    const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'DAVELYX admin' });
    if (error) throw error;
    factor = data;
    $('mfa-enrol').hidden = false;
    $('mfa-qr').src = data.totp.qr_code;
    $('mfa-secret').textContent = data.totp.secret;
  }
  say('Enter the 6-digit code from your authenticator app.');
  $('mfa-form').onsubmit = async (event) => {
    event.preventDefault();
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code: event.currentTarget.code.value.trim() });
    if (error) return say(error.message, 'error');
    accessToken = (await sb.auth.getSession()).data.session.access_token;
    enter();
  };
}

$('dev-form').addEventListener('submit', (event) => {
  event.preventDefault();
  accessToken = event.currentTarget.token.value.trim();
  enter();
});

$('sign-out').addEventListener('click', async () => {
  accessToken = null; lastBatch = null;
  if (supabase) await supabase.auth.signOut().catch(() => {});
  location.reload();
});

async function enter() {
  try {
    const me = await api('/api/admin/me');
    $('sign-in').hidden = true; $('dashboard').hidden = false; $('sign-out').hidden = false;
    say(`Signed in as ${me.email}.`, 'ok');
    await refresh();
  } catch (error) {
    accessToken = null;
    say(error.message, 'error');
  }
}

// ---- Dashboard data ----
async function refresh() {
  await Promise.all([loadSummary(), loadCodes(), loadJobs(), loadReferences()]).catch((e) => say(e.message, 'error'));
}
$('refresh').addEventListener('click', refresh);

async function loadSummary() {
  const { codes: c, jobs: j } = await api('/api/admin/summary');
  const boxes = [
    ['Codes issued', c.total], ['Not yet used', c.unredeemed], ['Redeemed', c.redeemed], ['Fully used', c.fully_used], ['Disabled', c.disabled],
    ['Report / Slides / Bundle', `${c.report_codes} / ${c.slides_codes} / ${c.bundle_codes}`],
    ['Report credits left', c.report_credits_left], ['Slide credits left', c.slides_credits_left],
    ['Jobs completed', j.succeeded], ['Jobs failed', j.failed], ['In progress', j.in_progress],
    ['OpenAI tokens', (j.input_tokens + j.output_tokens).toLocaleString()], ['Est. OpenAI cost', `$${j.cost_usd.toFixed(2)}`],
  ];
  $('stats').innerHTML = boxes.map(([label, value]) => `<div class="stat-box"><strong>${esc(value)}</strong><span>${esc(label)}</span></div>`).join('');
}

const credit = (used, reserved, total) => (total ? `${used}${reserved ? `+${reserved}` : ''} / ${total}` : '—');

async function loadCodes() {
  const q = new URLSearchParams({ status: $('code-status').value, product: $('code-product').value, hint: $('code-hint').value.trim(), limit: '200' });
  const { codes } = await api(`/api/admin/codes?${q}`);
  $('code-rows').innerHTML = codes.length ? codes.map((c) => `<tr>
    <td><code>…${esc(c.code_hint)}</code></td><td>${esc(PRODUCT[c.product])}</td>
    <td>${credit(c.report_used, c.report_reserved, c.report_credits)}</td><td>${credit(c.slides_used, c.slides_reserved, c.slides_credits)}</td>
    <td><span class="pill ${c.status === 'disabled' ? 'off' : ''}">${esc(c.status)}</span>${c.disabled_reason ? `<br><span class="small muted">${esc(c.disabled_reason)}</span>` : ''}</td>
    <td>${fmtDate(c.first_redeemed_at)}</td><td>${esc(c.batch_label || '')}</td>
    <td><button class="btn small" type="button" data-id="${esc(c.id)}" data-next="${c.status === 'active' ? 'disabled' : 'active'}">${c.status === 'active' ? 'Disable' : 'Enable'}</button></td></tr>`).join('')
    : '<tr><td colspan="8" class="muted">No codes match.</td></tr>';
}
['code-status', 'code-product'].forEach((id) => $(id).addEventListener('change', () => loadCodes().catch((e) => say(e.message, 'error'))));
$('code-hint').addEventListener('input', () => loadCodes().catch((e) => say(e.message, 'error')));

$('code-rows').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-id]');
  if (!btn) return;
  const next = btn.dataset.next;
  let reason = null;
  if (next === 'disabled') {
    reason = prompt('Reason for disabling this code (optional):', '');
    if (reason === null) return;
  }
  btn.disabled = true;
  try {
    await api(`/api/admin/codes/${btn.dataset.id}/status`, { method: 'POST', body: JSON.stringify({ status: next, reason }) });
    say(next === 'disabled' ? 'Code disabled. Any open customer session for it has been ended.' : 'Code re-enabled.', 'ok');
    await Promise.all([loadCodes(), loadSummary()]);
  } catch (error) { say(error.message, 'error'); btn.disabled = false; }
});

async function loadJobs() {
  const q = new URLSearchParams({ status: $('job-status').value, limit: '100' });
  const { jobs } = await api(`/api/admin/jobs?${q}`);
  $('job-rows').innerHTML = jobs.length ? jobs.map((j) => `<tr><td>${fmtDate(j.created_at)}</td><td><code>…${esc(j.code_hint)}</code></td><td>${esc(j.kind)}</td>
    <td><span class="pill ${j.status === 'failed' ? 'off' : j.status === 'succeeded' ? '' : 'warn'}">${esc(j.status)}</span></td>
    <td>${(j.input_tokens + j.output_tokens).toLocaleString()}</td><td>$${j.cost_usd.toFixed(3)}</td><td class="small">${esc(j.error || '')}</td></tr>`).join('')
    : '<tr><td colspan="7" class="muted">No generation jobs yet.</td></tr>';
}
$('job-status').addEventListener('change', () => loadJobs().catch((e) => say(e.message, 'error')));

// ---- Batch generation ----
const batchForm = $('batch-form');
const num = (name) => Number(batchForm.elements[name].value || 0);
function batchTotal() { return num('report_count') + num('slides_count') + num('bundle_count'); }
batchForm.addEventListener('input', () => { $('batch-total').textContent = `Total: ${batchTotal()} codes`; });

batchForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const total = batchTotal();
  if (total < 1) return say('Enter how many codes to generate for at least one product.', 'error');
  if (!confirm(`Generate ${total} new access codes? Each one can be sold to a customer.`)) return;
  const body = {
    label: batchForm.elements.label.value.trim(),
    groups: [
      { product: 'report', count: num('report_count'), reportCredits: num('report_credits') },
      { product: 'slides', count: num('slides_count'), slidesCredits: num('slides_credits') },
      { product: 'bundle', count: num('bundle_count'), reportCredits: num('bundle_report_credits'), slidesCredits: num('bundle_slides_credits') },
    ].filter((g) => g.count > 0),
  };
  const btn = batchForm.querySelector('button[type="submit"]');
  btn.disabled = true;
  try {
    lastBatch = await api('/api/admin/batches', { method: 'POST', body: JSON.stringify(body) });
    lastBatch.label = body.label;
    $('batch-count').textContent = lastBatch.codes.length;
    $('batch-rows').innerHTML = lastBatch.codes.map((c) => `<tr><td><code>${esc(c.code)}</code></td><td>${esc(PRODUCT[c.product])}</td><td>${c.reportCredits || '—'}</td><td>${c.slidesCredits || '—'}</td></tr>`).join('');
    $('batch-result').hidden = false;
    say(`${lastBatch.codes.length} codes generated. Download the CSV now: they cannot be shown again.`, 'ok');
    await Promise.all([loadSummary(), loadCodes()]);
  } catch (error) { say(error.message, 'error'); }
  finally { btn.disabled = false; }
});

$('download-csv').addEventListener('click', () => {
  if (!lastBatch) return;
  const blob = new Blob([codesToCsv(lastBatch.codes, lastBatch.label)], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `davelyx-codes-${new Date(lastBatch.createdAt).toISOString().slice(0, 10)}-${lastBatch.batchId.slice(0, 8)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('copy-codes').addEventListener('click', async () => {
  if (!lastBatch) return;
  try { await navigator.clipboard.writeText(lastBatch.codes.map((c) => `${c.code}\t${PRODUCT[c.product]}`).join('\n')); say('Codes copied.', 'ok'); }
  catch { say('Could not copy automatically. Use Download CSV instead.', 'error'); }
});
$('clear-codes').addEventListener('click', () => {
  lastBatch = null; $('batch-rows').innerHTML = ''; $('batch-result').hidden = true;
  say('Codes hidden from this page.');
});
// ---- Reference documents (private examples, default template, writing instructions) ----
const REFERENCE_SLOTS = [
  ['reference_report', 'Example technical report', 'A completed, good-quality SIWES report (Word .docx). Guides the writing style, simple English, depth and tables.', '.docx'],
  ['reference_template', 'Default report template', 'The official institutional template (Word .docx). Its chapter and section headings and the guidance under them become the default structure. Page size and fonts stay on the DAVELYX default (A4, Times New Roman 12 pt, 1.5 spacing, 1-inch margins).', '.docx'],
  ['reference_slides', 'Example presentation', 'A good SIWES presentation (PowerPoint .pptx). Guides slide style and theme colours.', '.pptx'],
  ['reference_instructions', 'Writing instructions', 'Extra rules for the writer (Word .docx or .txt).', '.docx,.txt'],
];
let references = [];
async function loadReferences() {
  ({ references } = await api('/api/admin/references'));
  $('reference-panel').innerHTML = REFERENCE_SLOTS.map(([kind, title, help, accept]) => {
    const versions = references.filter((r) => r.kind === kind);
    const rows = versions.map((r) => `<tr><td>${esc(r.filename)}</td><td>${fmtDate(r.created_at)}</td><td>${(r.size_bytes / 1024).toFixed(0)} KB</td>
      <td>${r.active ? '<span class="pill">In use</span>' : '<span class="pill off">Not used</span>'}</td>
      <td class="row-gap"><button class="btn small" type="button" data-ref-download="${esc(r.id)}" data-name="${esc(r.filename)}">Download</button>
      ${r.active ? `<button class="btn small" type="button" data-ref-active="false" data-id="${esc(r.id)}">Stop using</button>` : `<button class="btn small" type="button" data-ref-active="true" data-id="${esc(r.id)}">Use this version</button>`}
      <button class="btn small" type="button" data-ref-delete="${esc(r.id)}" data-name="${esc(r.filename)}">Remove</button></td></tr>`).join('');
    return `<div class="reference-slot"><h3>${esc(title)}</h3><p class="muted small">${esc(help)}</p>
      <label>Upload a new version<input type="file" data-ref-kind="${kind}" accept="${accept}"></label>
      ${versions.length ? `<div class="table-wrap"><table><thead><tr><th>File</th><th>Uploaded</th><th>Size</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted small">Nothing uploaded: the built-in DAVELYX default is used.</p>'}</div>`;
  }).join('');
}
$('refresh-references').addEventListener('click', () => loadReferences().catch((e) => say(e.message, 'error')));
$('reference-panel').addEventListener('change', async (event) => {
  const input = event.target.closest('input[data-ref-kind]'); const file = input?.files[0]; if (!file) return;
  say(`Uploading ${file.name}…`);
  try {
    const res = await fetch(`/api/admin/references?kind=${encodeURIComponent(input.dataset.refKind)}`, {
      method: 'POST', body: file,
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Upload failed (${res.status})`);
    say(`${file.name} uploaded and now in use for new generations.`, 'ok');
    await loadReferences();
  } catch (error) { say(error.message, 'error'); }
  finally { input.value = ''; }
});
$('reference-panel').addEventListener('click', async (event) => {
  const b = event.target.closest('button'); if (!b) return;
  try {
    if (b.dataset.refDownload) {
      const res = await fetch(`/api/admin/references/${b.dataset.refDownload}`, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const a = document.createElement('a'); a.href = URL.createObjectURL(await res.blob()); a.download = b.dataset.name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } else if (b.dataset.refActive) {
      await api(`/api/admin/references/${b.dataset.id}/status`, { method: 'POST', body: JSON.stringify({ active: b.dataset.refActive === 'true' }) });
      say(b.dataset.refActive === 'true' ? 'This version is now used for new generations.' : 'This file is no longer used. The DAVELYX default applies unless another version is in use.', 'ok');
      await loadReferences();
    } else if (b.dataset.refDelete) {
      if (!confirm(`Permanently remove "${b.dataset.name}"? This cannot be undone.`)) return;
      await api(`/api/admin/references/${b.dataset.refDelete}`, { method: 'DELETE' });
      say('Reference removed.', 'ok');
      await loadReferences();
    }
  } catch (error) { say(error.message, 'error'); }
});

window.addEventListener('beforeunload', (event) => { if (lastBatch) { event.preventDefault(); event.returnValue = ''; } });
