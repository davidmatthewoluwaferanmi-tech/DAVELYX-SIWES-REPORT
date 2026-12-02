// Local Postgres (PGlite, WASM) for development and tests. Applies supabase/migrations in order.
// Never used in production: production uses server/db.js with the Supabase connection string.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../supabase/migrations');

export async function createLocalDb(dataDir) {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  // Stand-ins for objects Supabase provides.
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
  return { pg, ...wrap(pg), tx: (fn) => pg.transaction((tx) => fn(wrap(tx))), end: () => pg.close() };
}
