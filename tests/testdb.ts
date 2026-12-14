// A fresh, empty database per test: in-process PGlite by default, or a real PostgreSQL
// when TEST_DATABASE_URL is set (its public schema is wiped, so point it at a throwaway database).
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { fromPglite, openDb, type DB } from '../server/db.ts';

export async function testDb(): Promise<DB> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return fromPglite(new PGlite() as any);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  return openDb(url);
}
