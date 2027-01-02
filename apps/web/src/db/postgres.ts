import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { Pool } from 'pg'
import type { ReadDb, Store, StoreOptions, TxDb } from './client'
import * as pgSchema from './schema.pg'
import { seedIfEmpty } from './seed'

/** Advisory lock key shared by migrations and write transactions. */
export const PG_WRITE_LOCK_KEY = 1_651_269_987

/** Ends a write transaction whose server vanished, so that it does not keep the lock. */
const IDLE_IN_TX_TIMEOUT_MS = 30_000
const CONNECTION_TIMEOUT_MS = 10_000

export function isPgUniqueViolation(err: unknown): boolean {
  let cur: unknown = err
  const seen = new Set<unknown>()
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur)
    if ('code' in cur && (cur as { code?: unknown }).code === '23505') {
      return true
    }
    cur = 'cause' in cur ? (cur as { cause?: unknown }).cause : null
  }
  return false
}

/** Shared PostgreSQL store built around any Drizzle PgDatabase (pg Pool or PGlite). */
export function buildPostgresStore(
  db: PgDatabase<PgQueryResultHKT, typeof pgSchema>,
  close: () => Promise<void>,
): Store {
  const inTx = new AsyncLocalStorage<{ active: boolean }>()
  let tail: Promise<unknown> = Promise.resolve()
  const readDb = db as unknown as ReadDb

  return {
    db: readDb,
    t: pgSchema,
    transaction: <A>(f: (tx: TxDb) => Promise<A>): Promise<A> => {
      if (inTx.getStore()?.active) {
        return Promise.reject(
          new Error(
            'Nested store.transaction() or store.snapshot() is not allowed (would deadlock).',
          ),
        )
      }
      const run = tail.then(async () => {
        const scope = { active: true }
        try {
          return await db.transaction(
            async (tx) => {
              // The timeout is set here because PgBouncer refuses it as a connection option.
              await tx.execute(
                sql.raw(
                  `SELECT set_config('idle_in_transaction_session_timeout', '${IDLE_IN_TX_TIMEOUT_MS}', true), pg_advisory_xact_lock(${PG_WRITE_LOCK_KEY})`,
                ),
              )
              return inTx.run(scope, () => f(tx as unknown as TxDb))
            },
            { isolationLevel: 'read committed' },
          )
        } finally {
          scope.active = false
        }
      })
      tail = run.catch(() => {})
      return run
    },
    snapshot: async <A>(f: (tx: ReadDb) => Promise<A>): Promise<A> => {
      if (inTx.getStore()?.active) {
        throw new Error(
          'Nested store.transaction() or store.snapshot() is not allowed (would deadlock).',
        )
      }
      const scope = { active: true }
      try {
        return await db.transaction(
          async (tx) => inTx.run(scope, () => f(tx as unknown as ReadDb)),
          { isolationLevel: 'repeatable read', accessMode: 'read only' },
        )
      } finally {
        scope.active = false
      }
    },
    dialect: {
      now: async (tx) => {
        const [row] = await tx
          .select({
            ms: sql<number>`cast(floor(extract(epoch from clock_timestamp()) * 1000) as bigint)`.mapWith(
              Number,
            ),
          })
          .from(sql`(values (1)) as _clock`)
        return Number(row!.ms)
      },
      usedBytes: async () => {
        const [row] = await readDb
          .select({
            bytes: sql<number>`pg_database_size(current_database())`.mapWith(Number),
          })
          .from(sql`(values (1)) as _size`)
        return Number(row?.bytes ?? 0)
      },
      isUniqueViolation: isPgUniqueViolation,
    },
    close,
  }
}

export async function createPostgresStore(
  url: string,
  options?: StoreOptions,
): Promise<Store> {
  const pool = new Pool({
    connectionString: url,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    // Lets Node's beforeExit fire on SIGTERM so waiting checks flush before shutdown.
    allowExitOnIdle: true,
  })
  // The pool reports errors of idle clients only. A client that the server drops in the middle of a
  // transaction would crash the process, so each has a listener, and the pool's stays silent.
  pool.on('error', () => {})
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      console.error('[db] PostgreSQL client error:', err.message)
    })
  })

  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await pool.end()
  }

  try {
    const migrationsFolder =
      options?.migrationsFolder ?? path.resolve(process.cwd(), 'drizzle', 'pg')

    if (fs.existsSync(migrationsFolder)) {
      const client = await pool.connect()
      try {
        await client.query(`SELECT pg_advisory_lock(${PG_WRITE_LOCK_KEY})`)
        const migrationDb = drizzle(client, { schema: pgSchema })
        await migrate(migrationDb, { migrationsFolder })
      } finally {
        // Closes the connection, which also gives the lock back.
        client.release(true)
      }
    }

    const db = drizzle(pool, { schema: pgSchema })
    const store = buildPostgresStore(db, close)

    if (options?.runSeed !== false) {
      await seedIfEmpty(store)
    }

    return store
  } catch (err) {
    await close().catch(() => {})
    throw err
  }
}
