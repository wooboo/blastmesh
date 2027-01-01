import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core'
import * as schema from './schema'
import { seedIfEmpty } from './seed'

export type Tables = typeof schema

export type TxDb = Pick<
  BaseSQLiteDatabase<'async', unknown, typeof schema>,
  'select' | 'selectDistinct' | 'insert' | 'update' | 'delete'
>

export type ReadDb = Pick<TxDb, 'select' | 'selectDistinct'>

export interface Dialect {
  readonly now: (db: ReadDb) => Promise<number>
  readonly usedBytes: () => Promise<number>
  readonly isUniqueViolation: (err: unknown) => boolean
}

export interface Store {
  /** Read-only connection; never sees uncommitted writes from an open transaction. */
  readonly db: ReadDb
  readonly t: Tables
  /** Serializes writes on the writer connection with BEGIN IMMEDIATE / COMMIT / ROLLBACK. */
  readonly transaction: <A>(f: (tx: TxDb) => Promise<A>) => Promise<A>
  readonly dialect: Dialect
  readonly close: () => void
}

const GLOBAL_STORE_KEY = '__blastmesh_store_promise__'
const GLOBAL_WRITER_QUEUES_KEY = '__blastmesh_sqlite_writer_queues__'

function storeSlot(): { promise: Promise<Store> | null } {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_STORE_KEY] ??= { promise: null }
  return g[GLOBAL_STORE_KEY] as { promise: Promise<Store> | null }
}

// Two connections to the same SQLite file inside one Node process share one event loop, so a
// synchronous BEGIN IMMEDIATE on the second connection would block the first from committing.
function writerQueues(): Map<string, Promise<unknown>> {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_WRITER_QUEUES_KEY] ??= new Map<string, Promise<unknown>>()
  return g[GLOBAL_WRITER_QUEUES_KEY] as Map<string, Promise<unknown>>
}

export async function createStore(
  dbPath: string,
  options?: {
    readonly runSeed?: boolean
    readonly migrationsFolder?: string
    readonly now?: () => number
  },
): Promise<Store> {
  // Two better-sqlite3 connections cannot share ':memory:', so back it with a temporary file.
  let tempDir: string | null = null
  let actualPath = dbPath
  if (dbPath === ':memory:') {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-mem-'))
    actualPath = path.join(tempDir, 'blastmesh.db')
  } else {
    const dir = path.dirname(path.resolve(dbPath))
    fs.mkdirSync(dir, { recursive: true })
  }

  let writer: Database.Database | null = null
  let reader: Database.Database | null = null
  // The writer closes last: only then does SQLite move the WAL into the database file, so that a
  // copy of that one file made after a stop is complete.
  const close = () => {
    process.off('exit', close)
    reader?.close()
    writer?.close()
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  }
  process.once('exit', close)

  try {
    const writerConn = new Database(actualPath)
    writer = writerConn
    writerConn.pragma('journal_mode = WAL')
    writerConn.pragma('foreign_keys = ON')
    writerConn.pragma('busy_timeout = 5000')

    const writerDrizzle = drizzle(writerConn, { schema })
    const migrationsFolder =
      options?.migrationsFolder ?? path.resolve(process.cwd(), 'drizzle')

    if (fs.existsSync(migrationsFolder)) {
      migrate(writerDrizzle, { migrationsFolder })
    }

    const readerConn = new Database(actualPath, { readonly: true })
    reader = readerConn
    readerConn.pragma('busy_timeout = 5000')
    const readerDrizzle = drizzle(readerConn, { schema })

    const inTx = new AsyncLocalStorage<{ active: boolean }>()
    const resolvedPath = path.resolve(actualPath)
    const queues = writerQueues()

    const writerDb = writerDrizzle as unknown as TxDb
    const readerDb = readerDrizzle as unknown as ReadDb

    const now = options?.now ?? Date.now

    const store: Store = {
      db: readerDb,
      t: schema,
      transaction: <A>(f: (tx: TxDb) => Promise<A>): Promise<A> => {
        if (inTx.getStore()?.active) {
          return Promise.reject(
            new Error('Nested store.transaction() is not allowed (would deadlock).'),
          )
        }
        const prev = queues.get(resolvedPath) ?? Promise.resolve()
        const run = prev.then(async () => {
          const scope = { active: true }
          writerConn.exec('BEGIN IMMEDIATE')
          try {
            const result = await inTx.run(scope, () => f(writerDb))
            writerConn.exec('COMMIT')
            return result
          } catch (err) {
            if (writerConn.inTransaction) writerConn.exec('ROLLBACK')
            throw err
          } finally {
            scope.active = false
          }
        })
        const settled = run.catch(() => {})
        queues.set(resolvedPath, settled)
        void settled.then(() => {
          if (queues.get(resolvedPath) === settled) queues.delete(resolvedPath)
        })
        return run
      },
      dialect: {
        // SQLite has no server; its clock is this machine's.
        now: async () => now(),
        usedBytes: async () => {
          const pragma = (name: string) =>
            (readerConn.pragma(name, { simple: true }) as number) ?? 0
          return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size')
        },
        isUniqueViolation: (err: unknown) =>
          err instanceof Error && err.message.includes('UNIQUE constraint failed'),
      },
      close,
    }

    if (options?.runSeed !== false) {
      await seedIfEmpty(store)
    }

    return store
  } catch (err) {
    close()
    throw err
  }
}

export function getStore(): Promise<Store> {
  const slot = storeSlot()
  if (!slot.promise) {
    const dbPath = process.env.DATABASE_PATH ?? './data/blastmesh.db'
    slot.promise = createStore(dbPath).catch((err) => {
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
