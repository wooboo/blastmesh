import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import { getTableName } from 'drizzle-orm'
import { Client, Pool } from 'pg'
import type { Store } from './client'
import { buildPostgresStore, createPostgresStore } from './postgres'
import { DEFAULT_GRAPH_ID, DEFAULT_GRAPH_SLUG } from './schema'
import * as pgSchema from './schema.pg'
import { seedIfEmpty } from './seed'
import { createSqliteStore } from './sqlite'

export type TestDialect = 'sqlite' | 'postgresql'

export function testDialect(): TestDialect {
  return process.env['BLASTMESH_TEST_DB'] === 'postgresql' ? 'postgresql' : 'sqlite'
}

export function testDatabaseUrl(): string | null {
  const url = process.env['TEST_DATABASE_URL']?.trim()
  return url ? url : null
}

/** True when running PostgreSQL tests on single-connection PGlite rather than a real server. */
export function isPglite(): boolean {
  return testDialect() === 'postgresql' && testDatabaseUrl() === null
}

export interface TestStore {
  readonly store: Store
  readonly cleanup: () => Promise<void>
}

/** The same store with another clock of the database. */
export const withClock = (store: Store, now: () => number): Store => ({
  ...store,
  dialect: { ...store.dialect, now: async () => now() },
})

const PG_MIGRATIONS_FOLDER = path.resolve(process.cwd(), 'drizzle', 'pg')

const ALL_PG_TABLES = Object.values(pgSchema)
  .map((value) => {
    try {
      return getTableName(value as Parameters<typeof getTableName>[0])
    } catch {
      return null
    }
  })
  .filter((name): name is string => Boolean(name))

const TRUNCATE_SQL = `TRUNCATE TABLE ${ALL_PG_TABLES.map((name) => `"${name}"`).join(', ')} RESTART IDENTITY CASCADE`

const INSERT_DEFAULT_GRAPH_SQL = `
INSERT INTO "graphs" ("id", "slug", "name", "description", "layout_mode", "created_at", "updated_at")
VALUES ('${DEFAULT_GRAPH_ID}', '${DEFAULT_GRAPH_SLUG}', 'Default Graph', 'Primary dependency and downtime impact map.', 'dagre-lr', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
ON CONFLICT DO NOTHING`

// One migrated PGlite instance per Vitest worker, reset via TRUNCATE between tests.
let workerPglitePromise: Promise<PGlite> | null = null
let workerPgliteBusy = false

async function makeFreshPglite(): Promise<PGlite> {
  const pglite = new PGlite()
  const db = drizzlePglite(pglite, { schema: pgSchema })
  await migratePglite(db, { migrationsFolder: PG_MIGRATIONS_FOLDER })
  return pglite
}

async function acquirePglite(): Promise<{
  readonly pglite: PGlite
  readonly release: () => Promise<void>
}> {
  if (!workerPgliteBusy) {
    workerPgliteBusy = true
    try {
      workerPglitePromise ??= makeFreshPglite().catch((err) => {
        workerPglitePromise = null
        throw err
      })
      const pglite = await workerPglitePromise
      await pglite.exec(`${TRUNCATE_SQL}; ${INSERT_DEFAULT_GRAPH_SQL};`)
      let released = false
      return {
        pglite,
        release: async () => {
          if (released) return
          released = true
          workerPgliteBusy = false
        },
      }
    } catch (err) {
      workerPgliteBusy = false
      throw err
    }
  }
  const extra = await makeFreshPglite()
  return {
    pglite: extra,
    release: async () => {
      await extra.close()
    },
  }
}

// Helpers for creating/dropping temporary databases on a real PostgreSQL server (TEST_DATABASE_URL).
function makeDatabaseUrl(adminUrl: string, dbName: string): string {
  const url = new URL(adminUrl)
  url.pathname = `/${dbName}`
  return url.toString()
}

export async function createTempPostgresDatabase(
  adminUrl: string,
): Promise<{ readonly url: string; readonly dbName: string; readonly drop: () => Promise<void> }> {
  const prefix = process.env['BLASTMESH_TEST_PG_PREFIX'] || 'bm_test_'
  const dbName = `${prefix}${crypto.randomBytes(6).toString('hex')}`
  const quoted = `"${dbName.replace(/"/g, '""')}"`

  const admin = new Client({ connectionString: adminUrl })
  await admin.connect()
  try {
    await admin.query(`CREATE DATABASE ${quoted}`)
  } finally {
    await admin.end()
  }

  let dropped = false
  return {
    url: makeDatabaseUrl(adminUrl, dbName),
    dbName,
    drop: async () => {
      if (dropped) return
      dropped = true
      const cleanupClient = new Client({ connectionString: adminUrl })
      await cleanupClient.connect()
      try {
        await cleanupClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        )
        await cleanupClient.query(`DROP DATABASE IF EXISTS ${quoted}`)
      } finally {
        await cleanupClient.end()
      }
    },
  }
}

// One migrated database per Vitest worker on TEST_DATABASE_URL, reset via TRUNCATE between tests.
let workerServerDbPromise: Promise<{ readonly url: string; readonly resetPool: Pool }> | null = null
let workerServerDbBusy = false

async function initWorkerServerDb(adminUrl: string) {
  const temp = await createTempPostgresDatabase(adminUrl)
  const bootstrap = await createPostgresStore(temp.url, { runSeed: false })
  await bootstrap.close()
  const resetPool = new Pool({ connectionString: temp.url, max: 1, allowExitOnIdle: true })
  resetPool.on('error', () => {})
  return { url: temp.url, resetPool }
}

async function acquireServerDb(adminUrl: string): Promise<{
  readonly url: string
  readonly release: () => Promise<void>
}> {
  if (!workerServerDbBusy) {
    workerServerDbBusy = true
    try {
      workerServerDbPromise ??= initWorkerServerDb(adminUrl).catch((err) => {
        workerServerDbPromise = null
        throw err
      })
      const workerDb = await workerServerDbPromise
      await workerDb.resetPool.query(TRUNCATE_SQL)
      await workerDb.resetPool.query(INSERT_DEFAULT_GRAPH_SQL)
      let released = false
      return {
        url: workerDb.url,
        release: async () => {
          if (released) return
          released = true
          workerServerDbBusy = false
        },
      }
    } catch (err) {
      workerServerDbBusy = false
      throw err
    }
  }
  const extra = await createTempPostgresDatabase(adminUrl)
  const bootstrap = await createPostgresStore(extra.url, { runSeed: false })
  await bootstrap.close()
  return {
    url: extra.url,
    release: () => extra.drop(),
  }
}

/** Creates an isolated test database for the active Vitest project (sqlite or postgresql). */
export async function createTestStore(options?: {
  readonly runSeed?: boolean
  /** Replaces the clock of the database. */
  readonly now?: () => number
  /** Forces a specific dialect instead of the active Vitest project. */
  readonly dialect?: TestDialect
}): Promise<TestStore> {
  const dialect = options?.dialect ?? testDialect()
  const runSeed = options?.runSeed ?? false

  if (dialect === 'sqlite') {
    const store = await createSqliteStore(':memory:', { runSeed })
    return {
      store: options?.now ? withClock(store, options.now) : store,
      cleanup: () => store.close(),
    }
  }

  const adminUrl = testDatabaseUrl()
  if (adminUrl) {
    const { url, release } = await acquireServerDb(adminUrl)
    // Schema is already migrated on this database; skip re-checking migrations for speed.
    const store = await createPostgresStore(url, {
      runSeed,
      migrationsFolder: '__already_migrated__',
    })
    return {
      store: options?.now ? withClock(store, options.now) : store,
      cleanup: async () => {
        await store.close()
        await release()
      },
    }
  }

  const { pglite, release } = await acquirePglite()
  const db = drizzlePglite(pglite, { schema: pgSchema })
  const store = buildPostgresStore(db, async () => {})
  if (runSeed) {
    await seedIfEmpty(store)
  }
  return {
    store: options?.now ? withClock(store, options.now) : store,
    cleanup: release,
  }
}

/** Opens one database twice, as two servers would. */
export async function createStorePair(
  now: () => number,
  options?: { readonly runSeed?: boolean; readonly dialect?: TestDialect },
): Promise<{
  readonly storeA: Store
  readonly storeB: Store
  readonly cleanup: () => Promise<void>
}> {
  const dialect = options?.dialect ?? testDialect()
  const runSeed = options?.runSeed ?? false

  if (dialect === 'sqlite') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-pair-'))
    const dbPath = path.join(dir, 'shared.db')
    // SQLite waits for a lock without yielding. Within one process that would also stop the other
    // store, which holds the lock, so the two take turns here.
    let tail: Promise<unknown> = Promise.resolve()
    const open = async (seed: boolean): Promise<Store> => {
      const store = await createSqliteStore(dbPath, { runSeed: seed })
      return {
        ...withClock(store, now),
        transaction: (f) => {
          const run = tail.then(() => store.transaction(f))
          tail = run.catch(() => {})
          return run
        },
        snapshot: (f) => {
          const run = tail.then(() => store.snapshot(f))
          tail = run.catch(() => {})
          return run
        },
      }
    }
    const storeA = await open(runSeed)
    const storeB = await open(false)
    return {
      storeA,
      storeB,
      cleanup: async () => {
        await storeB.close()
        await storeA.close()
        fs.rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  const adminUrl = testDatabaseUrl()
  if (adminUrl) {
    const { url, release } = await acquireServerDb(adminUrl)
    const rawA = await createPostgresStore(url, {
      runSeed,
      migrationsFolder: '__already_migrated__',
    })
    const rawB = await createPostgresStore(url, {
      runSeed: false,
      migrationsFolder: '__already_migrated__',
    })
    return {
      storeA: withClock(rawA, now),
      storeB: withClock(rawB, now),
      cleanup: async () => {
        await rawB.close()
        await rawA.close()
        await release()
      },
    }
  }

  const { pglite, release } = await acquirePglite()
  const dbA = drizzlePglite(pglite, { schema: pgSchema })
  const dbB = drizzlePglite(pglite, { schema: pgSchema })
  const rawA = buildPostgresStore(dbA, async () => {})
  const rawB = buildPostgresStore(dbB, async () => {})
  if (runSeed) {
    await seedIfEmpty(rawA)
  }
  return {
    storeA: withClock(rawA, now),
    storeB: withClock(rawB, now),
    cleanup: release,
  }
}
