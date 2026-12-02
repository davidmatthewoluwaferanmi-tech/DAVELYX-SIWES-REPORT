// Test database: real Postgres (PGlite, WASM) with the project's migrations applied.
// No Docker, no network, never touches Supabase.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { ROOT } from '../helpers.js';

const MIGRATIONS = join(ROOT, 'supabase/migrations');

export async function createTestDb() {
  const pg = new PGlite();
  // Minimal stand-ins for objects Supabase provides.
  await pg.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    end $$;
    create schema if not exists auth;
    create table if not exists auth.users (id uuid primary key, email text);
  `);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
    await pg.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
  }
  const wrap = (q) => ({ query: (text, params = []) => q.query(text, params) });
  return {
    pg,
    ...wrap(pg),
    tx: (fn) => pg.transaction((tx) => fn(wrap(tx))),
    end: () => pg.close(),
  };
}
