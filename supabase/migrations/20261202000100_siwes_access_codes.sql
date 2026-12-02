-- DAVELYX SIWES generator: access codes, credits, customer sessions, jobs and audit ledger.
--
-- Security model
-- * Everything lives in the private schema "siwes". It is NOT exposed through the Supabase
--   Data API, and anon/authenticated roles have no privileges on it. RLS is enabled with no
--   policies as a second barrier. Only the server (service connection) reads or writes it.
-- * Access codes are never stored in plaintext: code_hash = HMAC-SHA256(server secret, code).
-- * Credit changes happen only inside the functions below, each a single transaction that
--   locks the code row, so concurrent requests cannot overspend credits.
-- * credit_ledger is append-only (UPDATE/DELETE are rejected by trigger).

create schema if not exists siwes;
revoke all on schema siwes from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema siwes from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema siwes from authenticated'; end if;
end $$;

-- Administrators: Supabase Auth user ids allowed to use the admin API (checked server-side).
create table if not exists siwes.admin_users (
  user_id uuid primary key,
  email text not null,
  created_at timestamptz not null default now()
);

create table if not exists siwes.code_batches (
  id uuid primary key default gen_random_uuid(),
  label text not null default '' check (length(label) <= 120),
  created_by uuid,
  report_codes int not null default 0 check (report_codes >= 0),
  slides_codes int not null default 0 check (slides_codes >= 0),
  bundle_codes int not null default 0 check (bundle_codes >= 0),
  created_at timestamptz not null default now()
);

create table if not exists siwes.access_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  code_hint text not null check (length(code_hint) between 1 and 8),
  product text not null check (product in ('report', 'slides', 'bundle')),
  report_credits int not null default 0 check (report_credits between 0 and 20),
  slides_credits int not null default 0 check (slides_credits between 0 and 20),
  report_used int not null default 0 check (report_used >= 0),
  report_reserved int not null default 0 check (report_reserved >= 0),
  slides_used int not null default 0 check (slides_used >= 0),
  slides_reserved int not null default 0 check (slides_reserved >= 0),
  status text not null default 'active' check (status in ('active', 'disabled')),
  batch_id uuid references siwes.code_batches(id) on delete set null,
  created_at timestamptz not null default now(),
  first_redeemed_at timestamptz,
  last_used_at timestamptz,
  disabled_at timestamptz,
  disabled_reason text check (disabled_reason is null or length(disabled_reason) <= 300),
  constraint report_within_credits check (report_used + report_reserved <= report_credits),
  constraint slides_within_credits check (slides_used + slides_reserved <= slides_credits),
  constraint product_matches_credits check (
    (product = 'report' and report_credits > 0 and slides_credits = 0) or
    (product = 'slides' and slides_credits > 0 and report_credits = 0) or
    (product = 'bundle' and report_credits > 0 and slides_credits > 0)
  )
);
create index if not exists access_codes_batch_idx on siwes.access_codes(batch_id);

create table if not exists siwes.customer_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  code_id uuid not null references siwes.access_codes(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists customer_sessions_code_idx on siwes.customer_sessions(code_id);

create table if not exists siwes.generation_jobs (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null references siwes.access_codes(id) on delete cascade,
  kind text not null check (kind in ('report', 'slides')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed')),
  credit_state text not null default 'reserved' check (credit_state in ('reserved', 'consumed', 'released')),
  stage text not null default 'queued',
  lease_until timestamptz,
  error text,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric(10, 4) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists generation_jobs_code_idx on siwes.generation_jobs(code_id, kind, status);

create table if not exists siwes.credit_ledger (
  id bigint generated always as identity primary key,
  code_id uuid not null references siwes.access_codes(id) on delete cascade,
  job_id uuid references siwes.generation_jobs(id) on delete set null,
  kind text check (kind in ('report', 'slides')),
  action text not null check (action in ('issue', 'reserve', 'consume', 'release', 'disable', 'enable')),
  delta_used int not null default 0,
  delta_reserved int not null default 0,
  actor text not null default 'system',
  note text,
  created_at timestamptz not null default now()
);
create index if not exists credit_ledger_code_idx on siwes.credit_ledger(code_id, created_at);

create or replace function siwes.ledger_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'credit_ledger is append-only' using errcode = 'P0001';
end $$;
drop trigger if exists credit_ledger_no_update on siwes.credit_ledger;
create trigger credit_ledger_no_update before update or delete on siwes.credit_ledger
  for each row execute function siwes.ledger_is_append_only();

-- Fixed-window rate limiting shared by all server instances.
create table if not exists siwes.rate_limits (
  bucket text primary key,
  window_start timestamptz not null default now(),
  hits int not null default 0
);

-- Returns true when the request is allowed.
create or replace function siwes.hit_rate_limit(p_bucket text, p_limit int, p_window interval)
returns boolean language plpgsql as $$
declare v_hits int;
begin
  insert into siwes.rate_limits as r (bucket, window_start, hits) values (p_bucket, now(), 1)
  on conflict (bucket) do update set
    hits = case when r.window_start < now() - p_window then 1 else r.hits + 1 end,
    window_start = case when r.window_start < now() - p_window then now() else r.window_start end
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;

-- Read-only check: true when the bucket has reached its limit within the current window.
create or replace function siwes.is_rate_limited(p_bucket text, p_limit int, p_window interval)
returns boolean language sql stable as $$
  select coalesce((select hits >= p_limit from siwes.rate_limits
                   where bucket = p_bucket and window_start >= now() - p_window), false);
$$;

-- Reserve one credit of p_kind and create a job. Raises:
--   CODE_INACTIVE  code missing or disabled
--   WRONG_PRODUCT  the code's product does not include p_kind
--   JOB_IN_PROGRESS another job of this kind is still running for the code
--   NO_CREDITS     all credits of this kind are used or reserved
create or replace function siwes.reserve_credit(p_code_id uuid, p_kind text, p_lease interval default interval '15 minutes')
returns uuid language plpgsql as $$
declare
  v_code siwes.access_codes%rowtype;
  v_job uuid;
begin
  if p_kind not in ('report', 'slides') then raise exception 'WRONG_PRODUCT' using errcode = 'P0001'; end if;
  -- Row lock: concurrent reservations for the same code are serialised here.
  select * into v_code from siwes.access_codes where id = p_code_id for update;
  if not found or v_code.status <> 'active' then raise exception 'CODE_INACTIVE' using errcode = 'P0001'; end if;
  if (p_kind = 'report' and v_code.report_credits = 0) or (p_kind = 'slides' and v_code.slides_credits = 0) then
    raise exception 'WRONG_PRODUCT' using errcode = 'P0001';
  end if;
  if exists (select 1 from siwes.generation_jobs where code_id = p_code_id and kind = p_kind and status in ('queued', 'running')) then
    raise exception 'JOB_IN_PROGRESS' using errcode = 'P0001';
  end if;
  if (p_kind = 'report' and v_code.report_used + v_code.report_reserved >= v_code.report_credits)
     or (p_kind = 'slides' and v_code.slides_used + v_code.slides_reserved >= v_code.slides_credits) then
    raise exception 'NO_CREDITS' using errcode = 'P0001';
  end if;

  update siwes.access_codes set
    report_reserved = report_reserved + (p_kind = 'report')::int,
    slides_reserved = slides_reserved + (p_kind = 'slides')::int,
    last_used_at = now()
  where id = p_code_id;

  insert into siwes.generation_jobs (code_id, kind, lease_until) values (p_code_id, p_kind, now() + p_lease)
  returning id into v_job;
  insert into siwes.credit_ledger (code_id, job_id, kind, action, delta_reserved) values (p_code_id, v_job, p_kind, 'reserve', 1);
  return v_job;
end $$;

-- Finish a job exactly once. Success consumes the reserved credit; failure releases it.
-- Calling it again for an already-finished job changes nothing and returns the final state.
create or replace function siwes.finish_job(p_job_id uuid, p_success boolean, p_error text default null)
returns text language plpgsql as $$
declare
  v_job siwes.generation_jobs%rowtype;
begin
  select * into v_job from siwes.generation_jobs where id = p_job_id for update;
  if not found then raise exception 'JOB_NOT_FOUND' using errcode = 'P0001'; end if;
  if v_job.credit_state <> 'reserved' then return v_job.credit_state; end if;
  -- Lock the code row too so the counters move together with the job state.
  perform 1 from siwes.access_codes where id = v_job.code_id for update;

  if p_success then
    update siwes.access_codes set
      report_reserved = report_reserved - (v_job.kind = 'report')::int,
      report_used = report_used + (v_job.kind = 'report')::int,
      slides_reserved = slides_reserved - (v_job.kind = 'slides')::int,
      slides_used = slides_used + (v_job.kind = 'slides')::int,
      last_used_at = now()
    where id = v_job.code_id;
    update siwes.generation_jobs set status = 'succeeded', credit_state = 'consumed', stage = 'done', error = null,
      lease_until = null, finished_at = now(), updated_at = now() where id = p_job_id;
    insert into siwes.credit_ledger (code_id, job_id, kind, action, delta_used, delta_reserved)
      values (v_job.code_id, p_job_id, v_job.kind, 'consume', 1, -1);
    return 'consumed';
  else
    update siwes.access_codes set
      report_reserved = report_reserved - (v_job.kind = 'report')::int,
      slides_reserved = slides_reserved - (v_job.kind = 'slides')::int
    where id = v_job.code_id;
    update siwes.generation_jobs set status = 'failed', credit_state = 'released',
      error = left(coalesce(p_error, 'Generation failed'), 500),
      lease_until = null, finished_at = now(), updated_at = now() where id = p_job_id;
    insert into siwes.credit_ledger (code_id, job_id, kind, action, delta_reserved, note)
      values (v_job.code_id, p_job_id, v_job.kind, 'release', -1, left(p_error, 200));
    return 'released';
  end if;
end $$;

-- Release credits held by jobs whose lease expired (server crashed, browser closed mid-run).
create or replace function siwes.release_expired_jobs() returns int language plpgsql as $$
declare v_id uuid; v_count int := 0;
begin
  for v_id in select id from siwes.generation_jobs
              where credit_state = 'reserved' and lease_until < now()
              for update skip locked loop
    perform siwes.finish_job(v_id, false, 'Timed out');
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create or replace function siwes.set_code_status(p_code_id uuid, p_status text, p_actor text, p_reason text default null)
returns void language plpgsql as $$
begin
  if p_status not in ('active', 'disabled') then raise exception 'BAD_STATUS' using errcode = 'P0001'; end if;
  update siwes.access_codes set status = p_status,
    disabled_at = case when p_status = 'disabled' then now() else null end,
    disabled_reason = case when p_status = 'disabled' then left(p_reason, 300) else null end
  where id = p_code_id;
  if not found then raise exception 'CODE_NOT_FOUND' using errcode = 'P0001'; end if;
  -- Disabling also ends every customer session for that code.
  if p_status = 'disabled' then
    update siwes.customer_sessions set revoked_at = now() where code_id = p_code_id and revoked_at is null;
  end if;
  insert into siwes.credit_ledger (code_id, action, actor, note)
    values (p_code_id, case when p_status = 'disabled' then 'disable' else 'enable' end, p_actor, left(p_reason, 200));
end $$;

-- Lock everything down: RLS on, no policies, no grants for API roles.
alter table siwes.admin_users enable row level security;
alter table siwes.code_batches enable row level security;
alter table siwes.access_codes enable row level security;
alter table siwes.customer_sessions enable row level security;
alter table siwes.generation_jobs enable row level security;
alter table siwes.credit_ledger enable row level security;
alter table siwes.rate_limits enable row level security;

revoke all on all tables in schema siwes from public;
revoke all on all functions in schema siwes from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema siwes from anon';
    execute 'revoke all on all functions in schema siwes from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all tables in schema siwes from authenticated';
    execute 'revoke all on all functions in schema siwes from authenticated';
  end if;
end $$;
