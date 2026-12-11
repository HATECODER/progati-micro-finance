import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema.ts';
import { log } from '../logger.ts';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Anything that can run queries: the root db or an open transaction. */
export type Executor = Db | Tx;

let current: { db: Db; driver: 'postgres' | 'pglite'; close: () => Promise<void> } | null = null;

export interface InitDbOptions {
  /** Postgres connection string. Defaults to DATABASE_URL. */
  databaseUrl?: string;
  /** PGlite data directory; 'memory' for an ephemeral DB. Defaults to PGLITE_DIR or ./data/pglite. */
  pgliteDir?: string;
  /** Seed demo/reference data when the DB is empty. Default true. */
  seed?: boolean;
}

function migrationsFolder(): string {
  return process.env.MIGRATIONS_DIR || path.resolve(process.cwd(), 'drizzle');
}

/**
 * Connect, run migrations and seed. Uses PostgreSQL when DATABASE_URL is set,
 * otherwise an embedded PGlite (real Postgres compiled to WASM) for local dev and tests.
 */
export async function initDb(options: InitDbOptions = {}): Promise<Db> {
  if (current) return current.db;
  const databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL;

  if (databaseUrl) {
    const { Pool } = await import('pg');
    const { drizzle } = await import('drizzle-orm/node-postgres');
    const { migrate } = await import('drizzle-orm/node-postgres/migrator');
    const pool = new Pool({ connectionString: databaseUrl, max: Number(process.env.DB_POOL_MAX) || 10 });
    // An idle pooled connection can be closed by the server (e.g. a managed host suspending or
    // restarting its compute). Without a listener, pg's 'error' event would crash the process;
    // the pool discards the broken client and opens a new one on the next query.
    pool.on('error', (err) => log.error('db.pool.error', { err: String(err) }));
    const db = drizzle(pool, { schema }) as unknown as Db;
    await migrate(drizzle(pool), { migrationsFolder: migrationsFolder() });
    current = { db, driver: 'postgres', close: () => pool.end() };
  } else {
    if (process.env.NODE_ENV === 'production' && !process.env.PGLITE_DIR && !options.pgliteDir) {
      throw new Error('DATABASE_URL is required in production (set PGLITE_DIR to explicitly use the embedded database).');
    }
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const dir = options.pgliteDir ?? process.env.PGLITE_DIR ?? path.resolve(process.cwd(), 'data/pglite');
    // PGlite creates only the last path segment; make sure parents exist (e.g. a fresh clone has no ./data).
    if (dir !== 'memory') fs.mkdirSync(dir, { recursive: true });
    const client = dir === 'memory' ? new PGlite() : new PGlite(dir);
    const db = drizzle(client, { schema }) as unknown as Db;
    await migrate(drizzle(client), { migrationsFolder: migrationsFolder() });
    current = { db, driver: 'pglite', close: () => client.close() };
  }

  log.info('db.ready', { driver: current.driver });
  if (options.seed !== false) {
    const { seedIfEmpty } = await import('./seed.ts');
    await seedIfEmpty(current.db);
  }
  return current.db;
}

export function getDb(): Db {
  if (!current) throw new Error('Database not initialised. Call initDb() first.');
  return current.db;
}

export function dbDriver(): string | null {
  return current?.driver ?? null;
}

export async function pingDb(): Promise<boolean> {
  try {
    await getDb().execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

export async function closeDb(): Promise<void> {
  if (!current) return;
  const c = current;
  current = null;
  await c.close();
}
