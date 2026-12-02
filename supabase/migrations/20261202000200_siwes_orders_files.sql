-- DAVELYX SIWES generator: customer orders (student + training details + weekly records),
-- uploaded/generated files, and administrator reference documents. Private schema only.

create table if not exists siwes.orders (
  id uuid primary key default gen_random_uuid(),
  code_id uuid not null unique references siwes.access_codes(id) on delete cascade,
  student jsonb not null default '{}'::jsonb,
  training jsonb not null default '{}'::jsonb,
  weeks jsonb not null default '[]'::jsonb,
  student_references jsonb not null default '[]'::jsonb,
  instructions text not null default '' check (length(instructions) <= 4000),
  consent_version text,
  consent_at timestamptz,
  -- Set when the first document is generated: name, matric number and institution can no
  -- longer change, so one code cannot be reused for a different student.
  identity_locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delete_after timestamptz not null default now() + interval '30 days'
);

create table if not exists siwes.files (
  id uuid primary key default gen_random_uuid(),
  code_id uuid references siwes.access_codes(id) on delete cascade,
  job_id uuid references siwes.generation_jobs(id) on delete set null,
  owner text not null check (owner in ('customer', 'admin', 'system')),
  kind text not null check (kind in (
    'logbook', 'report_template', 'slides_template',
    'reference_report', 'reference_slides', 'reference_instructions',
    'output_docx', 'output_pdf', 'output_pptx')),
  filename text not null check (length(filename) between 1 and 200),
  mime text not null,
  size_bytes int not null check (size_bytes > 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key text not null unique,
  inspection jsonb not null default '{}'::jsonb,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  delete_after timestamptz,
  deleted_at timestamptz,
  constraint customer_files_have_code check (owner = 'admin' or code_id is not null)
);
create index if not exists files_code_idx on siwes.files(code_id, kind) where deleted_at is null;
create index if not exists files_reference_idx on siwes.files(kind, active) where owner = 'admin' and deleted_at is null;

-- Generated content (validated JSON) kept with the job so documents can be re-rendered and
-- bundle slides can reuse the report's validated facts.
alter table siwes.generation_jobs add column if not exists order_id uuid references siwes.orders(id) on delete set null;
alter table siwes.generation_jobs add column if not exists content jsonb;
alter table siwes.generation_jobs add column if not exists validation jsonb;

-- Retention: everything a customer supplied or received is removable after the retention date.
create or replace function siwes.expired_customer_files() returns setof siwes.files language sql stable as $$
  select * from siwes.files
   where owner <> 'admin' and deleted_at is null and delete_after is not null and delete_after < now();
$$;

alter table siwes.orders enable row level security;
alter table siwes.files enable row level security;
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
