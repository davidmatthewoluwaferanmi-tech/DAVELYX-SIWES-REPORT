// Read models for the administrator dashboard. Never returns plaintext codes (they are not stored).

export async function adminSummary(db) {
  const { rows: [codes] } = await db.query(`
    select count(*)::int as total,
           count(*) filter (where status = 'active')::int as active,
           count(*) filter (where status = 'disabled')::int as disabled,
           count(*) filter (where first_redeemed_at is not null)::int as redeemed,
           count(*) filter (where first_redeemed_at is null and status = 'active')::int as unredeemed,
           count(*) filter (where report_used = report_credits and slides_used = slides_credits)::int as fully_used,
           count(*) filter (where product = 'report')::int as report_codes,
           count(*) filter (where product = 'slides')::int as slides_codes,
           count(*) filter (where product = 'bundle')::int as bundle_codes,
           coalesce(sum(report_credits - report_used - report_reserved) filter (where status = 'active'), 0)::int as report_credits_left,
           coalesce(sum(slides_credits - slides_used - slides_reserved) filter (where status = 'active'), 0)::int as slides_credits_left
      from siwes.access_codes`);
  const { rows: [jobs] } = await db.query(`
    select count(*)::int as total,
           count(*) filter (where status = 'succeeded')::int as succeeded,
           count(*) filter (where status = 'failed')::int as failed,
           count(*) filter (where status in ('queued', 'running'))::int as in_progress,
           coalesce(sum(input_tokens), 0)::bigint as input_tokens,
           coalesce(sum(output_tokens), 0)::bigint as output_tokens,
           coalesce(sum(cost_usd), 0)::numeric(12, 4) as cost_usd
      from siwes.generation_jobs`);
  return {
    codes,
    jobs: { ...jobs, input_tokens: Number(jobs.input_tokens), output_tokens: Number(jobs.output_tokens), cost_usd: Number(jobs.cost_usd) },
  };
}

const CODE_FILTERS = {
  active: `c.status = 'active'`,
  disabled: `c.status = 'disabled'`,
  unredeemed: `c.first_redeemed_at is null and c.status = 'active'`,
  redeemed: `c.first_redeemed_at is not null`,
  used: `c.report_used = c.report_credits and c.slides_used = c.slides_credits`,
};

export async function listCodes(db, { status, product, hint, limit = 100, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (status && CODE_FILTERS[status]) where.push(CODE_FILTERS[status]);
  if (['report', 'slides', 'bundle'].includes(product)) { params.push(product); where.push(`c.product = $${params.length}`); }
  if (hint && /^[0-9A-Za-z]{1,4}$/.test(hint)) { params.push(hint.toUpperCase()); where.push(`c.code_hint = $${params.length}`); }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 500), Math.max(Number(offset) || 0, 0));
  const { rows } = await db.query(`
    select c.id, c.code_hint, c.product, c.status, c.report_credits, c.report_used, c.report_reserved,
           c.slides_credits, c.slides_used, c.slides_reserved, c.created_at, c.first_redeemed_at,
           c.last_used_at, c.disabled_reason, b.label as batch_label
      from siwes.access_codes c left join siwes.code_batches b on b.id = c.batch_id
     ${where.length ? 'where ' + where.join(' and ') : ''}
     order by c.created_at desc, c.id
     limit $${params.length - 1} offset $${params.length}`, params);
  return rows;
}

export async function listJobs(db, { status, limit = 100 } = {}) {
  const params = [];
  let where = '';
  if (['queued', 'running', 'succeeded', 'failed'].includes(status)) { params.push(status); where = 'where j.status = $1'; }
  params.push(Math.min(Math.max(Number(limit) || 100, 1), 500));
  const { rows } = await db.query(`
    select j.id, j.kind, j.status, j.stage, j.error, j.input_tokens, j.output_tokens, j.cost_usd,
           j.created_at, j.finished_at, c.code_hint, c.product
      from siwes.generation_jobs j join siwes.access_codes c on c.id = j.code_id
     ${where} order by j.created_at desc limit $${params.length}`, params);
  return rows.map((r) => ({ ...r, cost_usd: Number(r.cost_usd) }));
}
