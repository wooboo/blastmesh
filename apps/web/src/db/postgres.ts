import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { Client, Pool } from 'pg'
import type { LiveUpdates, ReadDb, Store, StoreOptions, TxDb } from './client'
import * as pgSchema from './schema.pg'
import { seedIfEmpty } from './seed'

/** Advisory lock key shared by migrations and write transactions. */
export const PG_WRITE_LOCK_KEY = 1_651_269_987

/** Ends a write transaction whose server vanished, so that it does not keep the lock. */
const IDLE_IN_TX_TIMEOUT_MS = 30_000
const CONNECTION_TIMEOUT_MS = 10_000
const LIVE_UPDATES_CHANNEL = 'blastmesh_events'
const LISTEN_KEEPALIVE_DELAY_MS = 10_000
const LISTEN_INITIAL_RETRY_MS = 250
const LISTEN_MAX_RETRY_MS = 5_000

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
  liveUpdates: LiveUpdates | null = null,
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
    liveUpdates,
    close,
  }
}

function createPostgresLiveUpdates(url: string, pool: Pool): LiveUpdates {
  let closed = false
  let started = false
  let hasConnectedOnce = false
  let attempt = 0
  let client: Client | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let onMessageCb: ((payload: string) => void) | null = null
  let onReconnectCb: (() => void) | null = null

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return
    const delay = Math.min(LISTEN_MAX_RETRY_MS, LISTEN_INITIAL_RETRY_MS * 2 ** Math.min(attempt, 6))
    attempt++
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      void connect()
    }, delay)
    reconnectTimer.unref()
  }

  const connect = async () => {
    if (closed) return
    const nextClient = new Client({
      connectionString: url,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      // Keep quiet LISTEN sockets alive across NATs and firewalls.
      keepAlive: true,
      keepAliveInitialDelayMillis: LISTEN_KEEPALIVE_DELAY_MS,
    })
    client = nextClient

    let connected = false
    let ended = false
    const handleDisconnect = () => {
      if (ended) return
      ended = true
      if (client === nextClient) client = null
      if (closed) return
      scheduleReconnect()
    }

    nextClient.on('error', (err) => {
      if (connected && !closed) {
        console.error('[realtime] PostgreSQL listener error:', err.message)
      }
      handleDisconnect()
    })
    nextClient.on('end', () => {
      handleDisconnect()
    })
    nextClient.on('notification', (msg) => {
      if (msg.channel === LIVE_UPDATES_CHANNEL && msg.payload) {
        onMessageCb?.(msg.payload)
      }
    })

    try {
      await nextClient.connect()
      if (closed) {
        await nextClient.end().catch(() => {})
        return
      }
      await nextClient.query(`LISTEN ${LIVE_UPDATES_CHANNEL}`)
      if (closed) {
        await nextClient.end().catch(() => {})
        return
      }
      connected = true
      // Must not keep the event loop alive, or beforeExit never runs after SIGTERM.
      ;(nextClient as Client & { unref?: () => void }).unref?.()
      const reconnected = hasConnectedOnce
      hasConnectedOnce = true
      attempt = 0
      if (reconnected) {
        onReconnectCb?.()
      }
    } catch (err) {
      if (!closed) {
        console.error(
          '[realtime] PostgreSQL listener failed:',
          err instanceof Error ? err.message : String(err),
        )
      }
      await nextClient.end().catch(() => {})
      handleDisconnect()
    }
  }

  return {
    send: async (payload: string) => {
      await pool.query('SELECT pg_notify($1, $2)', [LIVE_UPDATES_CHANNEL, payload])
    },
    listen: (onMessage, onReconnect) => {
      onMessageCb = onMessage
      onReconnectCb = onReconnect
      if (started || closed) return
      started = true
      void connect()
    },
    stop: async () => {
      if (closed) return
      closed = true
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      const active = client
      client = null
      if (active) {
        await active.end().catch(() => {})
      }
    },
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

  const liveUpdates = createPostgresLiveUpdates(url, pool)

  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await liveUpdates.stop().catch(() => {})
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
    const store = buildPostgresStore(db, close, liveUpdates)

    if (options?.runSeed !== false) {
      await seedIfEmpty(store)
    }

    return store
  } catch (err) {
    await close().catch(() => {})
    throw err
  }
}
