// PostgreSQL access: a small async helper layer over node-postgres, versioned migrations, transactions.
// Queries are written with `?` placeholders; they become $1, $2 … here.
import pg from 'pg';

type Row = Record<string, any>;

/** Anything that runs a query: the pool, a transaction's client, or an in-process PGlite in tests. */
export interface DB {
  query(sql: string, params: unknown[]): Promise<Row[]>;
  /** Run fn in one transaction; inside, use the DB it is given. Nested calls join the outer transaction. */
  transaction<T>(fn: (db: DB) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** `?` → `$n`, skipping quoted strings and identifiers. */
export function numbered(sql: string) {
  let n = 0, out = '', q: string | null = null;
  for (const ch of sql) {
    if (q) { if (ch === q) q = null; out += ch; continue; }
    if (ch === "'" || ch === '"') { q = ch; out += ch; continue; }
    out += ch === '?' ? `$${++n}` : ch;
  }
  return out;
}

export const all = (db: DB, sql: string, ...p: unknown[]) => db.query(numbered(sql), p);
export const one = async (db: DB, sql: string, ...p: unknown[]) => (await db.query(numbered(sql), p))[0] as Row | undefined;
export const run = async (db: DB, sql: string, ...p: unknown[]) => { await db.query(numbered(sql), p); };
/** INSERT … RETURNING id, giving the id. */
export const insertId = async (db: DB, sql: string, ...p: unknown[]) => (await db.query(numbered(`${sql} RETURNING id`), p))[0].id as number;
export const tx = <T>(db: DB, fn: (db: DB) => Promise<T>) => db.transaction(fn);
export const now = () => new Date().toISOString();

// ------------------------------------------------------------------ node-postgres
class PgClient implements DB {
  private c: pg.PoolClient;
  constructor(c: pg.PoolClient) { this.c = c; }
  async query(sql: string, params: unknown[]) { return (await this.c.query(sql, params as any[])).rows; }
  transaction<T>(fn: (db: DB) => Promise<T>): Promise<T> { return fn(this); }
  async close() { /* released by the pool */ }
}

class PgPool implements DB {
  private pool: pg.Pool;
  constructor(pool: pg.Pool) { this.pool = pool; }
  async query(sql: string, params: unknown[]) { return (await this.pool.query(sql, params as any[])).rows; }
  async transaction<T>(fn: (db: DB) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const r = await fn(new PgClient(c));
      await c.query('COMMIT');
      return r;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
  close() { return this.pool.end(); }
}

/** Connect with a postgres:// URL and bring the schema up to date. */
export async function openDb(url: string): Promise<DB> {
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.PG_POOL_MAX ?? 10) });
  pool.on('error', (e) => console.error('PostgreSQL pool error:', e.message));
  const db = new PgPool(pool);
  await migrate(db);
  return db;
}

// ------------------------------------------------------------------ PGlite (tests)
type PgliteQ = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Row[] }>;
  exec(sql: string): Promise<{ rows: Row[] }[]>;
};
type Pglite = PgliteQ & { transaction<T>(fn: (t: PgliteQ) => Promise<T>): Promise<T>; close(): Promise<void> };

/** Wrap an in-process PGlite so tests run on real PostgreSQL without a server. */
export async function fromPglite(pgl: Pglite): Promise<DB> {
  const wrap = (q: PgliteQ, inTx: boolean): DB => ({
    // Parameterless SQL may hold several statements (migrations), which only exec accepts.
    async query(sql, params) { return params.length ? (await q.query(sql, params)).rows : ((await q.exec(sql)).at(-1)?.rows ?? []); },
    transaction: (fn) => (inTx ? fn(wrap(q, true)) : pgl.transaction((t) => fn(wrap(t, true)))),
    close: () => pgl.close(),
  });
  const db = wrap(pgl, false);
  await migrate(db);
  return db;
}

// ------------------------------------------------------------------ schema
// Append only: each entry runs once, in order, recorded in schema_migrations. Never edit a shipped entry.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE rate_libraries (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL,
    edition TEXT NOT NULL,
    note TEXT,
    is_sample BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE rate_items (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    library_id INTEGER NOT NULL REFERENCES rate_libraries(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    description TEXT NOT NULL,
    unit TEXT NOT NULL,
    rate DOUBLE PRECISION NOT NULL
  );
  CREATE INDEX rate_items_lib ON rate_items(library_id);

  CREATE TABLE projects (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'residential',
    location TEXT NOT NULL DEFAULT '',
    rate_library_id INTEGER REFERENCES rate_libraries(id) ON DELETE SET NULL,
    cost_index DOUBLE PRECISION NOT NULL DEFAULT 100,
    location_factor DOUBLE PRECISION NOT NULL DEFAULT 1,
    gst_pct DOUBLE PRECISION NOT NULL DEFAULT 18,
    verified_by TEXT,
    verified_at TIMESTAMPTZ,
    verified_snapshot JSONB,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  );

  -- One floor plan. data is the whole ingested drawing in mm; region, when set, is the floor's box on it.
  CREATE TABLE sheets (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL,
    floor_name TEXT NOT NULL,
    repeat INTEGER NOT NULL DEFAULT 1,
    version INTEGER NOT NULL DEFAULT 1,
    data JSONB NOT NULL,
    layer_map JSONB NOT NULL,
    region JSONB,
    uploaded_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX sheets_project ON sheets(project_id);

  CREATE TABLE elements (
    id TEXT PRIMARY KEY,
    seq INTEGER GENERATED ALWAYS AS IDENTITY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sheet_id INTEGER NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    geom JSONB NOT NULL,
    props JSONB NOT NULL,
    confidence DOUBLE PRECISION NOT NULL,
    notes JSONB NOT NULL,
    source JSONB NOT NULL,
    verified BOOLEAN NOT NULL DEFAULT false,
    deleted BOOLEAN NOT NULL DEFAULT false,
    origin TEXT NOT NULL DEFAULT 'auto'
  );
  CREATE INDEX elements_sheet ON elements(sheet_id, seq);

  -- Saved layer → element mappings, reused on every later upload.
  CREATE TABLE layer_maps (
    layer TEXT PRIMARY KEY,
    target TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
  );

  CREATE TABLE assumptions (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    seq INTEGER GENERATED ALWAYS AS IDENTITY,
    label TEXT NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit TEXT NOT NULL,
    reason TEXT NOT NULL,
    sheet_id INTEGER REFERENCES sheets(id) ON DELETE CASCADE,
    resolved_by TEXT,
    resolved_at TIMESTAMPTZ,
    PRIMARY KEY (project_id, key)
  );

  -- Every engineer correction, kept as labelled training data.
  CREATE TABLE corrections (
    id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id INTEGER NOT NULL,
    element_id TEXT NOT NULL,
    action TEXT NOT NULL,
    before TEXT,
    after TEXT,
    by_user TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
  );
  CREATE INDEX corrections_project ON corrections(project_id);

  CREATE TABLE rate_choices (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    rate_item_id INTEGER REFERENCES rate_items(id) ON DELETE SET NULL,
    manual_rate DOUBLE PRECISION,
    manual_note TEXT,
    confirmed_by TEXT NOT NULL,
    confirmed_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (project_id, item_key)
  );

  -- Confirmed matches train future suggestions.
  CREATE TABLE match_memory (
    library_id INTEGER NOT NULL REFERENCES rate_libraries(id) ON DELETE CASCADE,
    item_key TEXT NOT NULL,
    rate_item_id INTEGER NOT NULL REFERENCES rate_items(id) ON DELETE CASCADE,
    count INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (library_id, item_key)
  );
  `,
];

async function migrate(db: DB) {
  await db.transaction(async (t) => {
    // One migrator at a time, even with several app processes starting together.
    await t.query('SELECT pg_advisory_xact_lock(7243100)', []);
    await t.query('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())', []);
    const done = new Set((await t.query('SELECT version FROM schema_migrations', [])).map((r) => r.version as number));
    for (let i = 0; i < MIGRATIONS.length; i++) {
      if (done.has(i + 1)) continue;
      await t.query(MIGRATIONS[i], []);
      await t.query('INSERT INTO schema_migrations (version) VALUES ($1)', [i + 1]);
    }
  });
}
