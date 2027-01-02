import { getTableConfig as getPgTableConfig } from 'drizzle-orm/pg-core'
import { getTableConfig as getSqliteTableConfig } from 'drizzle-orm/sqlite-core'
import { describe, expect, it, vi } from 'vitest'
import boot from '@/server/boot'
import { resolveDatabaseConfig, validateStartupConfig } from './client'
import { isPgUniqueViolation } from './postgres'
import * as pgSchema from './schema.pg'
import * as sqliteSchema from './schema.sqlite'

// Compile-time check: both schemas export the exact same tables and infer equal select/insert row types.
type ExactEqual<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
  ? true
  : false
type AssertTrue<T extends true> = T

type _SameTableKeys = AssertTrue<ExactEqual<keyof typeof pgSchema, keyof typeof sqliteSchema>>

type TableKeys = keyof typeof pgSchema
type _SameSelectRows = {
  [K in TableKeys]: ExactEqual<
    (typeof pgSchema)[K]['$inferSelect'],
    (typeof sqliteSchema)[K]['$inferSelect']
  >
}
type _SameInsertRows = {
  [K in TableKeys]: ExactEqual<
    (typeof pgSchema)[K]['$inferInsert'],
    (typeof sqliteSchema)[K]['$inferInsert']
  >
}

// Keep the compile-time type assertions referenced so TypeScript checks every table concretely.
const _assertTableKeys: _SameTableKeys = true
const _assertSelectRows: Record<TableKeys, true> = null as unknown as _SameSelectRows
const _assertInsertRows: Record<TableKeys, true> = null as unknown as _SameInsertRows
void [_assertTableKeys, _assertSelectRows, _assertInsertRows]

function normalizeDefault(value: unknown): unknown {
  if (value === undefined) return undefined
  return value
}

describe('SQLite and PostgreSQL schema parity', () => {
  it('describes the exact same tables, columns, nullability, defaults, keys, indexes, and foreign keys', () => {
    const pgKeys = Object.keys(pgSchema).sort()
    const sqliteKeys = Object.keys(sqliteSchema).sort()
    expect(pgKeys).toEqual(sqliteKeys)

    for (const key of pgKeys) {
      const pgCfg = getPgTableConfig(pgSchema[key as TableKeys])
      const sqliteCfg = getSqliteTableConfig(sqliteSchema[key as TableKeys])

      expect(pgCfg.name).toBe(sqliteCfg.name)

      // Columns: names, nullability, defaults, primary/unique flags, and COLLATE "C" on PG text columns.
      const pgCols = pgCfg.columns.map((c) => ({
        name: c.name,
        notNull: c.notNull,
        primary: c.primary,
        isUnique: c.isUnique,
        hasDefault: c.hasDefault,
        default: normalizeDefault(c.default),
      }))
      const sqliteCols = sqliteCfg.columns.map((c) => ({
        name: c.name,
        notNull: c.notNull,
        primary: c.primary,
        isUnique: c.isUnique,
        hasDefault: c.hasDefault,
        default: normalizeDefault(c.default),
      }))
      expect(pgCols, `columns of ${pgCfg.name}`).toEqual(sqliteCols)

      for (const col of pgCfg.columns) {
        if (col.dataType === 'string' || col.columnType === 'PgCustomColumn') {
          expect(col.getSQLType(), `collation of ${pgCfg.name}.${col.name}`).toBe(
            'text COLLATE "C"',
          )
        }
      }

      // Composite primary keys.
      const pgPks = pgCfg.primaryKeys.map((pk) => pk.columns.map((c) => c.name))
      const sqlitePks = sqliteCfg.primaryKeys.map((pk) => pk.columns.map((c) => c.name))
      expect(pgPks, `primaryKeys of ${pgCfg.name}`).toEqual(sqlitePks)

      // Indexes (names, uniqueness, columns).
      const pgIndexes = pgCfg.indexes
        .map((idx) => ({
          name: idx.config.name ?? '',
          unique: idx.config.unique,
          columns: idx.config.columns.map((c) => ('name' in c ? c.name : String(c))),
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      const sqliteIndexes = sqliteCfg.indexes
        .map((idx) => ({
          name: idx.config.name ?? '',
          unique: idx.config.unique,
          columns: idx.config.columns.map((c) => ('name' in c ? c.name : String(c))),
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
      expect(pgIndexes, `indexes of ${pgCfg.name}`).toEqual(sqliteIndexes)

      // Foreign keys (columns, referenced table & columns, onDelete).
      const formatFks = (
        fks: ReadonlyArray<{
          reference: () => {
            columns: ReadonlyArray<{ name: string }>
            foreignTable: unknown
            foreignColumns: ReadonlyArray<{ name: string }>
          }
          onDelete?: string | undefined
        }>,
        tableNameOf: (t: unknown) => string,
      ) =>
        fks
          .map((fk) => {
            const ref = fk.reference()
            return {
              columns: ref.columns.map((c) => c.name),
              foreignTable: tableNameOf(ref.foreignTable),
              foreignColumns: ref.foreignColumns.map((c) => c.name),
              onDelete: fk.onDelete ?? null,
            }
          })
          .sort((a, b) => a.columns.join(',').localeCompare(b.columns.join(',')))

      const pgFks = formatFks(pgCfg.foreignKeys, (t) =>
        getPgTableConfig(t as Parameters<typeof getPgTableConfig>[0]).name,
      )
      const sqliteFks = formatFks(sqliteCfg.foreignKeys, (t) =>
        getSqliteTableConfig(t as Parameters<typeof getSqliteTableConfig>[0]).name,
      )
      expect(pgFks, `foreignKeys of ${pgCfg.name}`).toEqual(sqliteFks)
    }
  })
})

describe('DATABASE_URL parsing and startup checks', () => {
  it('defaults to SQLite when DATABASE_URL is unset or empty', () => {
    expect(resolveDatabaseConfig({})).toEqual({
      kind: 'sqlite',
      path: './data/blastmesh.db',
    })
    expect(resolveDatabaseConfig({ DATABASE_URL: '   ', DATABASE_PATH: '/data/custom.db' })).toEqual(
      {
        kind: 'sqlite',
        path: '/data/custom.db',
      },
    )
  })

  it('selects PostgreSQL for postgres:// and postgresql:// URLs', () => {
    expect(
      resolveDatabaseConfig({ DATABASE_URL: 'postgres://user:pass@db.example:5432/blastmesh' }),
    ).toEqual({
      kind: 'postgresql',
      url: 'postgres://user:pass@db.example:5432/blastmesh',
    })
    expect(
      resolveDatabaseConfig({ DATABASE_URL: 'postgresql://db.example/blastmesh?sslmode=require' }),
    ).toEqual({
      kind: 'postgresql',
      url: 'postgresql://db.example/blastmesh?sslmode=require',
    })
    expect(
      resolveDatabaseConfig({ DATABASE_URL: 'postgresql:///blastmesh?host=/var/run/postgresql' }),
    ).toEqual({
      kind: 'postgresql',
      url: 'postgresql:///blastmesh?host=/var/run/postgresql',
    })
  })

  it('rejects unsupported schemes and malformed URLs without leaking credentials', () => {
    expect(() =>
      resolveDatabaseConfig({ DATABASE_URL: 'mysql://admin:supersecret@db.example/blastmesh' }),
    ).toThrow(/Unsupported DATABASE_URL scheme "mysql:"/)
    try {
      resolveDatabaseConfig({ DATABASE_URL: 'mysql://admin:supersecret@db.example/blastmesh' })
    } catch (err) {
      expect((err as Error).message).not.toContain('supersecret')
      expect((err as Error).message).not.toContain('admin')
    }

    expect(() => resolveDatabaseConfig({ DATABASE_URL: 'not-a-url-secret-token' })).toThrow(
      /Invalid DATABASE_URL/,
    )
    try {
      resolveDatabaseConfig({ DATABASE_URL: 'not-a-url-secret-token' })
    } catch (err) {
      expect((err as Error).message).not.toContain('secret-token')
    }

    expect(() => resolveDatabaseConfig({ DATABASE_URL: 'postgres:///no-host' })).toThrow(
      /missing host/,
    )
  })

  it('requires SESSION_SECRET when DATABASE_URL points to PostgreSQL, and exits with code 1 at boot', () => {
    expect(validateStartupConfig({})).toEqual({
      kind: 'sqlite',
      path: './data/blastmesh.db',
    })
    expect(() =>
      validateStartupConfig({ DATABASE_URL: 'postgres://db.example/blastmesh' }),
    ).toThrow(/SESSION_SECRET is required/)
    expect(() =>
      validateStartupConfig({
        DATABASE_URL: 'postgres://db.example/blastmesh',
        SESSION_SECRET: '   ',
      }),
    ).toThrow(/SESSION_SECRET is required/)
    expect(
      validateStartupConfig({
        DATABASE_URL: 'postgres://db.example/blastmesh',
        SESSION_SECRET: 'a-long-random-secret',
      }),
    ).toEqual({
      kind: 'postgresql',
      url: 'postgres://db.example/blastmesh',
    })

    const savedUrl = process.env['DATABASE_URL']
    const savedSecret = process.env['SESSION_SECRET']
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`)
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      process.env['DATABASE_URL'] = 'postgres://db.example/blastmesh'
      delete process.env['SESSION_SECRET']
      expect(() => boot()).toThrow('process.exit(1)')
      expect(errSpy).toHaveBeenCalledWith(expect.stringMatching(/SESSION_SECRET is required/))
    } finally {
      exitSpy.mockRestore()
      errSpy.mockRestore()
      if (savedUrl === undefined) delete process.env['DATABASE_URL']
      else process.env['DATABASE_URL'] = savedUrl
      if (savedSecret === undefined) delete process.env['SESSION_SECRET']
      else process.env['SESSION_SECRET'] = savedSecret
    }
  })
})

describe('isPgUniqueViolation', () => {
  it('finds PostgreSQL SQLSTATE 23505 directly and through nested cause chains', () => {
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true)
    expect(isPgUniqueViolation(new Error('wrapped', { cause: { code: '23505' } }))).toBe(true)
    expect(
      isPgUniqueViolation(
        new Error('outer', { cause: new Error('inner', { cause: { code: '23505' } }) }),
      ),
    ).toBe(true)

    expect(isPgUniqueViolation({ code: '23503' })).toBe(false)
    expect(isPgUniqueViolation(new Error('other'))).toBe(false)
    expect(isPgUniqueViolation(null)).toBe(false)
    expect(isPgUniqueViolation('23505')).toBe(false)

    // Cyclic cause chain terminates safely.
    const cyclic: { cause?: unknown } = {}
    cyclic.cause = cyclic
    expect(isPgUniqueViolation(cyclic)).toBe(false)
  })
})
