import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import type { ReadDb, Store, StoreOptions, Tables, TxDb } from './client'
import * as sqliteSchema from './schema.sqlite'
import { seedIfEmpty } from './seed'

export async function createSqliteStore(
  dbPath: string,
  options?: StoreOptions,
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
  let closed = false
  // The writer closes last: only then does SQLite move the WAL into the database file, so that a
  // copy of that one file made after a stop is complete.
  const closeSync = () => {
    if (closed) return
    closed = true
    process.off('exit', closeSync)
    reader?.close()
    writer?.close()
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  }
  process.once('exit', closeSync)

  try {
    const writerConn = new Database(actualPath)
    writer = writerConn
    writerConn.pragma('journal_mode = WAL')
    writerConn.pragma('foreign_keys = ON')
    writerConn.pragma('busy_timeout = 5000')

    const writerDrizzle = drizzle(writerConn, { schema: sqliteSchema })
    const migrationsFolder =
      options?.migrationsFolder ?? path.resolve(process.cwd(), 'drizzle', 'sqlite')

    if (fs.existsSync(migrationsFolder)) {
      migrate(writerDrizzle, { migrationsFolder })
    }

    const readerConn = new Database(actualPath, { readonly: true })
    reader = readerConn
    readerConn.pragma('busy_timeout = 5000')
    const readerDrizzle = drizzle(readerConn, { schema: sqliteSchema })

    const inTx = new AsyncLocalStorage<{ active: boolean }>()
    let tail: Promise<unknown> = Promise.resolve()

    // Query code is typed against the PostgreSQL schema; both schemas share identical row types.
    const writerDb = writerDrizzle as unknown as TxDb
    const readerDb = readerDrizzle as unknown as ReadDb
    const tables = sqliteSchema as unknown as Tables

    const runTx = <A>(f: (tx: TxDb) => Promise<A>): Promise<A> => {
      if (inTx.getStore()?.active) {
        return Promise.reject(
          new Error('Nested store.transaction() or store.snapshot() is not allowed (would deadlock).'),
        )
      }
      const run = tail.then(async () => {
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
      tail = run.catch(() => {})
      return run
    }

    const store: Store = {
      db: readerDb,
      t: tables,
      transaction: runTx,
      snapshot: (f) => runTx((tx) => f(tx)),
      dialect: {
        // SQLite has no server; its clock is this machine's.
        now: async () => Date.now(),
        usedBytes: async () => {
          const pragma = (name: string) =>
            (readerConn.pragma(name, { simple: true }) as number) ?? 0
          return (pragma('page_count') - pragma('freelist_count')) * pragma('page_size')
        },
        isUniqueViolation: (err: unknown) =>
          err instanceof Error && err.message.includes('UNIQUE constraint failed'),
      },
      liveUpdates: null,
      close: async () => {
        closeSync()
      },
    }

    if (options?.runSeed !== false) {
      await seedIfEmpty(store)
    }

    return store
  } catch (err) {
    closeSync()
    throw err
  }
}
