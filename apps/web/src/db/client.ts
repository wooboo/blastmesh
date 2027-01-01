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

function storeSlot(): { promise: Promise<Store> | null } {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_STORE_KEY] ??= { promise: null }
  return g[GLOBAL_STORE_KEY] as { promise: Promise<Store> | null }
}

export async function createStore(
  dbPath: string,
  options?: { readonly runSeed?: boolean; readonly migrationsFolder?: string },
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

  let cleaned = false
  const removeTemp = () => {
    if (!tempDir || cleaned) return
    cleaned = true
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
  const onExit = () => removeTemp()
  if (tempDir) process.once('exit', onExit)

  const writer = new Database(actualPath)
  let reader: Database.Database | null = null

  try {
    writer.pragma('journal_mode = WAL')
    writer.pragma('foreign_keys = ON')
    writer.pragma('busy_timeout = 5000')

    const writerDrizzle = drizzle(writer, { schema })
    const migrationsFolder =
      options?.migrationsFolder ?? path.resolve(process.cwd(), 'drizzle')

    if (fs.existsSync(migrationsFolder)) {
      migrate(writerDrizzle, { migrationsFolder })
    }

    reader = new Database(actualPath, { readonly: true })
    reader.pragma('busy_timeout = 5000')
    const readerDrizzle = drizzle(reader, { schema })

    const inTx = new AsyncLocalStorage<{ active: boolean }>()
    let tail: Promise<unknown> = Promise.resolve()

    const writerDb = writerDrizzle as unknown as TxDb
    const readerDb = readerDrizzle as unknown as ReadDb
    const readerConn = reader

    const store: Store = {
      db: readerDb,
      t: schema,
      transaction: <A>(f: (tx: TxDb) => Promise<A>): Promise<A> => {
        if (inTx.getStore()?.active) {
          return Promise.reject(
            new Error('Nested store.transaction() is not allowed (would deadlock).'),
          )
        }
        const run = tail.then(async () => {
          const scope = { active: true }
          writer.exec('BEGIN IMMEDIATE')
          try {
            const result = await inTx.run(scope, () => f(writerDb))
            writer.exec('COMMIT')
            return result
          } catch (err) {
            if (writer.inTransaction) writer.exec('ROLLBACK')
            throw err
          } finally {
            scope.active = false
          }
        })
        tail = run.catch(() => {})
        return run
      },
      dialect: {
        usedBytes: async () => {
          const pragma = (name: string) =>
            (readerConn.pragma(name, { simple: true }) as number) ?? 0
          return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size')
        },
        isUniqueViolation: (err: unknown) =>
          err instanceof Error && err.message.includes('UNIQUE constraint failed'),
      },
      close: () => {
        readerConn.close()
        writer.close()
        if (tempDir) process.off('exit', onExit)
        removeTemp()
      },
    }

    if (options?.runSeed !== false) {
      await seedIfEmpty(store)
    }

    return store
  } catch (err) {
    reader?.close()
    writer.close()
    if (tempDir) process.off('exit', onExit)
    removeTemp()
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
