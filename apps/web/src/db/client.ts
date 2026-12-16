import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from './schema'
import { seedIfEmpty } from './seed'

export type AppDatabase = BetterSQLite3Database<typeof schema>

let cachedDb: AppDatabase | null = null
let cachedSqlite: Database.Database | null = null

export function createDatabase(
  dbPath: string,
  options?: { readonly runSeed?: boolean; readonly migrationsFolder?: string },
): { db: AppDatabase; sqlite: Database.Database } {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(path.resolve(dbPath))
    fs.mkdirSync(dir, { recursive: true })
  }

  const sqlite = new Database(dbPath)
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')

  const db = drizzle(sqlite, { schema })
  const migrationsFolder =
    options?.migrationsFolder ?? path.resolve(process.cwd(), 'drizzle')

  if (fs.existsSync(migrationsFolder)) {
    migrate(db, { migrationsFolder })
  }

  if (options?.runSeed !== false) {
    seedIfEmpty(db)
  }

  return { db, sqlite }
}

export function getDb(): AppDatabase {
  if (cachedDb) return cachedDb
  const dbPath = process.env.DATABASE_PATH ?? './data/blastmesh.db'
  const { db, sqlite } = createDatabase(dbPath)
  cachedDb = db
  cachedSqlite = sqlite
  return db
}

export function checkDbHealth(): boolean {
  try {
    getDb()
    const row = cachedSqlite?.prepare('SELECT 1 AS ok').get() as
      | { ok: number }
      | undefined
    return row?.ok === 1
  } catch {
    return false
  }
}
