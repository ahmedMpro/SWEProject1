// The single database connection used by the whole server: a PostgreSQL `pg` Pool behind the same small API
// the code used with SQLite (db.get / db.all / db.run / db.tx), now async. Callers keep writing `?` placeholders.
import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const MIGRATION_LOCK = 724163; // arbitrary constant for pg_advisory_xact_lock

// Keep the value shapes the code was written for: counts/sums as JS numbers (pg returns bigint/numeric as strings),
// timestamps as ISO strings like "2026-11-15T10:00:00.000Z" (what strftime('%Y-%m-%dT%H:%M:%fZ') produced), dates as "YYYY-MM-DD".
const T = pg.types.builtins;
const iso = (parse) => (v) => {
  const d = parse(v);
  return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : v;
};
const PARSERS = {
  [T.INT8]: Number,
  [T.NUMERIC]: Number,
  [T.TIMESTAMPTZ]: iso(pg.types.getTypeParser(T.TIMESTAMPTZ)),
  [T.TIMESTAMP]: iso(pg.types.getTypeParser(T.TIMESTAMP)),
  [T.DATE]: (v) => v,
};
const types = { getTypeParser: (oid, format) => PARSERS[oid] ?? pg.types.getTypeParser(oid, format) };

/** Convert `?` placeholders to `$1..$n`, leaving `?` inside quoted strings, quoted identifiers and comments alone. */
export function toPg(sql) {
  let out = '';
  let n = 0;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      const end = sql.indexOf(c, i + 1);
      const stop = end === -1 ? sql.length : end + 1;
      out += sql.slice(i, stop);
      i = stop - 1;
    } else if (c === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end;
      out += sql.slice(i, stop);
      i = stop - 1;
    } else if (c === '?') {
      out += `$${++n}`;
    } else out += c;
  }
  return out;
}

/** INSERTs get `RETURNING *` (unless they already return something) so db.run can report the new row's id. */
function withReturning(sql) {
  if (!/^\s*INSERT\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) return sql;
  return `${sql.replace(/[\s;]+$/, '')} RETURNING *`;
}

/** Apply every migrations/*.sql file that has not run yet, in filename order, all in one transaction. */
async function runMigrations(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      if (done.has(file)) continue;
      try {
        await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8'));
      } catch (e) {
        e.message = `migration ${file}: ${e.message}`;
        throw e;
      }
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Create the database named in `url` if it does not exist. Returns true when it was created, false when it already existed.
 * It first connects to the database itself, so a hosted database created in the provider's dashboard (where there may be
 * no "postgres" maintenance database or no right to CREATE DATABASE) works without any extra rights.
 */
export async function createDatabaseIfMissing(url) {
  const target = new URL(url);
  const name = decodeURIComponent(target.pathname.slice(1));
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`Unsupported database name: ${name}`);
  const probe = new pg.Client({ connectionString: url });
  try {
    await probe.connect();
    return false;
  } catch (e) {
    if (e.code !== '3D000') throw e;
  } finally {
    // 3D000 = database does not exist: create it below
    await probe.end().catch(() => {});
  }
  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (rowCount) return false;
    await client.query(`CREATE DATABASE ${name}`);
    return true;
  } catch (e) {
    if (e.code === '42P04') return false; // created concurrently by another process
    throw e;
  } finally {
    await client.end();
  }
}

export async function openDb(url = config.databaseUrl) {
  if (!url) throw new Error('DATABASE_URL is not set. See server/.env.example.');
  // Sessions run in UTC so SQL date maths is predictable; convert to Africa/Cairo explicitly where a local day is needed.
  const pool = new pg.Pool({ connectionString: url, types, options: '-c timezone=UTC', max: 10 });
  pool.on('error', (e) => console.error('[db] idle client error:', e.message));
  try {
    await runMigrations(pool);
  } catch (e) {
    await pool.end().catch(() => {});
    throw e;
  }
  return wrap(pool);
}

function wrap(pool) {
  // Inside db.tx every db.* call made from that async flow goes to the transaction's client, so callers need no changes.
  const als = new AsyncLocalStorage();
  const query = (sql, params) => {
    const store = als.getStore();
    // A callback that outlives its transaction (a timer or an un-awaited call started inside db.tx) must not reach the
    // released client, which may already belong to another request's transaction.
    return (store && !store.done ? store.client : pool).query(sql, params);
  };

  const db = {
    pool,
    all: async (sql, ...p) => (await query(toPg(sql), p)).rows,
    get: async (sql, ...p) => (await query(toPg(sql), p)).rows[0],
    /** Returns { changes, id } like the SQLite wrapper did; `lastID` is an alias of `id`. `id` is undefined when nothing was inserted. */
    run: async (sql, ...p) => {
      const r = await query(withReturning(toPg(sql)), p);
      const id = r.command === 'INSERT' ? r.rows.at(-1)?.id : undefined;
      return { changes: r.rowCount ?? 0, id, lastID: id };
    },
    /** Run raw SQL without parameters (several statements allowed). */
    exec: async (sql) => {
      await query(sql);
    },
    /**
     * Run fn atomically on one connection. Re-entrant: an inner call becomes a SAVEPOINT of the outer transaction.
     * Unlike SQLite's BEGIN IMMEDIATE this does NOT lock the whole database: use SELECT ... FOR UPDATE or a unique
     * constraint for check-then-insert logic.
     */
    async tx(fn) {
      const outer = als.getStore();
      if (outer) {
        const sp = `sp${++outer.depth}`;
        await outer.client.query(`SAVEPOINT ${sp}`);
        try {
          const out = await fn();
          await outer.client.query(`RELEASE SAVEPOINT ${sp}`);
          return out;
        } catch (e) {
          await outer.client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          await outer.client.query(`RELEASE SAVEPOINT ${sp}`);
          throw e;
        } finally {
          outer.depth--;
        }
      }
      const client = await pool.connect();
      let broken = null;
      const store = { client, depth: 0, done: false };
      try {
        await client.query('BEGIN');
        const out = await als.run(store, fn);
        await client.query('COMMIT');
        return out;
      } catch (e) {
        try {
          await client.query('ROLLBACK');
        } catch (re) {
          broken = re;
        }
        throw e;
      } finally {
        store.done = true;
        client.release(broken ?? undefined);
      }
    },
    close: () => pool.end(),
  };
  return db;
}
