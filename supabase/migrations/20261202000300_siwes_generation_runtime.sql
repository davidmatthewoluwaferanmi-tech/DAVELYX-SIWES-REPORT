-- Runtime fields for staged generation. Jobs advance one stage per request so no single request
-- runs long; a short run lock stops two browser tabs from running the same job at once.
alter table siwes.generation_jobs add column if not exists run_lock_until timestamptz;
alter table siwes.generation_jobs add column if not exists progress numeric(4, 3) not null default 0;
alter table siwes.generation_jobs add column if not exists attempts int not null default 0;
alter table siwes.generation_jobs add column if not exists model text;
