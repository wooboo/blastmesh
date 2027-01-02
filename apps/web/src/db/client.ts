import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import type * as pgSchema from './schema.pg'
import { createPostgresStore } from './postgres'
import { createSqliteStore } from './sqlite'

export type Tables = typeof pgSchema

export type TxDb = Pick<
  PgDatabase<PgQueryResultHKT, typeof pgSchema>,
  'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'
>

export type ReadDb = Pick<TxDb, 'select' | 'selectDistinct'>

export interface Dialect {
  /** The clock that every process on this database shares, in milliseconds. */
  readonly now: (db: ReadDb) => Promise<number>
  readonly usedBytes: () => Promise<number>
  readonly isUniqueViolation: (err: unknown) => boolean
}

/** Cross-replica event channel behind the Store boundary (null on SQLite). */
export interface LiveUpdates {
  readonly send: (payload: string) => Promise<void>
  readonly listen: (
    onMessage: (payload: string) => void,
    onReconnect: () => void,
  ) => void
  readonly stop: () => Promise<void>
}

export interface Store {
  /** Read-only connection; never sees uncommitted writes from an open transaction. */
  readonly db: ReadDb
  readonly t: Tables
  /** Serializes writes across processes. */
  readonly transaction: <A>(f: (tx: TxDb) => Promise<A>) => Promise<A>
  /** Reads several queries from one consistent moment without taking the write lock. */
  readonly snapshot: <A>(f: (tx: ReadDb) => Promise<A>) => Promise<A>
  readonly dialect: Dialect
  readonly liveUpdates: LiveUpdates | null
  readonly close: () => Promise<void>
}

export interface StoreOptions {
  readonly runSeed?: boolean
  readonly migrationsFolder?: string
}

export type DatabaseConfig =
  | { readonly kind: 'sqlite'; readonly path: string }
  | { readonly kind: 'postgresql'; readonly url: string }

/** Chooses SQLite or PostgreSQL from the environment without revealing credentials in errors. */
export function resolveDatabaseConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseConfig {
  const rawUrl = env['DATABASE_URL']?.trim() ?? ''
  if (rawUrl === '') {
    const dbPath = env['DATABASE_PATH']?.trim() || './data/blastmesh.db'
    return { kind: 'sqlite', path: dbPath }
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    throw new Error(
      'Invalid DATABASE_URL: expected a postgres:// or postgresql:// connection URL.',
    )
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(
      `Unsupported DATABASE_URL scheme "${parsed.protocol}": only postgres:// and postgresql:// are supported.`,
    )
  }

  if (!parsed.hostname && !parsed.searchParams.get('host')) {
    throw new Error(
      'Invalid DATABASE_URL: missing host in PostgreSQL connection URL.',
    )
  }

  return { kind: 'postgresql', url: rawUrl }
}

/** Validates configuration required before starting the server or opening the configured store. */
export function validateStartupConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DatabaseConfig {
  const config = resolveDatabaseConfig(env)
  if (config.kind === 'postgresql' && !env['SESSION_SECRET']?.trim()) {
    throw new Error(
      'SESSION_SECRET is required when using PostgreSQL (DATABASE_URL is set).',
    )
  }
  return config
}

const GLOBAL_STORE_KEY = '__blastmesh_store_promise__'

type StoreOpenListener = (store: Store) => void

interface StoreSlot {
  promise: Promise<Store> | null
  listeners?: Set<StoreOpenListener>
}

function storeSlot(): { promise: Promise<Store> | null; listeners: Set<StoreOpenListener> } {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_STORE_KEY] ??= { promise: null, listeners: new Set<StoreOpenListener>() }
  const slot = g[GLOBAL_STORE_KEY] as StoreSlot
  slot.listeners ??= new Set<StoreOpenListener>()
  return slot as { promise: Promise<Store> | null; listeners: Set<StoreOpenListener> }
}

/** Runs `listener` once the process-wide store opens (or immediately if already open). */
export function onStoreOpen(listener: StoreOpenListener): () => void {
  const slot = storeSlot()
  slot.listeners.add(listener)
  if (slot.promise) {
    void slot.promise
      .then((store) => {
        if (slot.listeners.has(listener)) listener(store)
      })
      .catch(() => {})
  }
  return () => {
    slot.listeners.delete(listener)
  }
}

/** Returns the store if it was already opened, without triggering a new connection. */
export async function getOpenedStore(): Promise<Store | null> {
  const slot = storeSlot()
  if (!slot.promise) return null
  try {
    return await slot.promise
  } catch {
    return null
  }
}

export function getStore(): Promise<Store> {
  const slot = storeSlot()
  if (!slot.promise) {
    slot.promise = Promise.resolve()
      .then(() => {
        const config = validateStartupConfig(process.env)
        return config.kind === 'postgresql'
          ? createPostgresStore(config.url)
          : createSqliteStore(config.path)
      })
      .then((store) => {
        for (const listener of slot.listeners) {
          try {
            listener(store)
          } catch (err) {
            console.error('[db] store open listener failed:', err)
          }
        }
        return store
      })
      .catch((err) => {
        slot.promise = null
        throw err
      })
  }
  return slot.promise
}

export async function checkDbHealth(): Promise<boolean> {
  try {
    const store = await getStore()
    await store.db.select({ id: store.t.graphs.id }).from(store.t.graphs).limit(1)
    return true
  } catch {
    return false
  }
}
