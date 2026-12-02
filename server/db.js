// Production database adapter: a direct Postgres connection to Supabase (service credentials,
// server-side only). Exposes the same tiny interface the tests use with PGlite.
import pg from 'pg';

export function createDb(connectionString, { max = 5 } = {}) {
  if (!connectionString) throw new Error('DATABASE_URL is not configured');
  const pool = new pg.Pool({ connectionString, max, ssl: { rejectUnauthorized: false } });
  return {
    query: (text, params) => pool.query(text, params),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn({ query: (text, params) => client.query(text, params) });
        await client.query('commit');
        return result;
      } catch (error) {
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    end: () => pool.end(),
  };
}
