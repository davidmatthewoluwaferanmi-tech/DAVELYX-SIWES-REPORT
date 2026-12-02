// Test database: real Postgres (PGlite, in memory) with the project's migrations applied.
// No Docker, no network, never touches Supabase.
import { createLocalDb } from '../../server/pglite.js';

export const createTestDb = () => createLocalDb();
