import fs from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'

const MIGRATION = 'common_components'
const AT = '2026-01-01T00:00:00.000Z'

interface Db {
  readonly exec: (sql: string) => Promise<unknown>
  readonly rows: (sql: string) => Promise<ReadonlyArray<unknown>>
  readonly close: () => Promise<unknown>
}

function openSqlite(): Db {
  const db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  return {
    exec: async (sql) => db.exec(sql),
    rows: async (sql) => db.prepare(sql).raw().all(),
    close: async () => db.close(),
  }
}

function openPostgres(): Db {
  const db = new PGlite()
  return {
    exec: (sql) => db.exec(sql),
    rows: async (sql) => (await db.query(sql, [], { rowMode: 'array' })).rows as Array<unknown>,
    close: () => db.close(),
  }
}

/** One row for each list of values, with the columns that the test does not care about. */
function insert(table: string, columns: string, rows: ReadonlyArray<ReadonlyArray<unknown>>): string {
  const literal = (v: unknown) =>
    v === null ? 'NULL' : typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v)
  return rows
    .map((row) => `INSERT INTO ${table} (${columns}) VALUES (${row.map(literal).join(', ')});`)
    .join('\n')
}

const graph = (id: string, slug: string, createdAt: string) => [id, slug, slug, '', 'dagre-lr', createdAt, AT]
const component = (id: string, graphId: string, slug: string, fields = {}, x: number | null = null) =>
  [id, graphId, slug, slug, 'Team', '', JSON.stringify(fields), x, x, AT, AT]
const tag = (id: string, graphId: string, slug: string, name: string, level: string | null) =>
  [id, graphId, 'node', slug, name, '', level, AT, AT]

const OLD_ROWS = [
  insert('graphs', 'id, slug, name, description, layout_mode, created_at, updated_at', [
    graph('g-main', 'main', '2026-01-01'),
    graph('g-shop', 'shop', '2026-01-02'),
    graph('g-lab', 'lab', '2026-01-03'),
  ]),
  insert(
    'components',
    'id, graph_id, slug, name, team, description, custom_fields_json, pos_x, pos_y, created_at, updated_at',
    [
      component('c-db', 'g-main', 'db', { 'checkin.run.max_age_minutes': 5 }, 10),
      component('c-dump', 'g-main', 'dump', { 'checkin.a.upstream': 'db#run' }),
      component('c-shop-db', 'g-shop', 'db', { 'checkin.run.max_age_minutes': 5, n: true }, 20),
      component('c-shop-web', 'g-shop', 'web'),
      component('c-shop-dump', 'g-shop', 'dump', {
        'checkin.a.upstream': 'db#run',
        'checkin.b.upstream': 'dump#a',
        'checkin.c.upstream': 'web#x',
        note: '.upstream":"db#run',
      }),
      component('c-lab-web', 'g-lab', 'web'),
      // Has the slug that `web` of the lab would get.
      component('c-lab-taken', 'g-lab', 'web-lab'),
    ],
  ),
  insert('tags', 'id, graph_id, scope, slug, name, description, alert_level, created_at, updated_at', [
    tag('t-down', 'g-main', 'down', 'Down', 'info'),
    tag('t-shop-down', 'g-shop', 'down', 'Shop down', 'critical'),
    tag('t-shop-gold', 'g-shop', 'gold', 'Gold', null),
  ]),
  insert('component_tags', 'id, component_id, tag_id', [
    ['ct-1', 'c-db', 't-down'],
    ['ct-2', 'c-shop-db', 't-shop-down'],
    ['ct-3', 'c-shop-db', 't-shop-gold'],
  ]),
  insert(
    'custom_fields',
    'id, graph_id, scope, key, label, field_type, options_json, created_at, updated_at',
    [
      ['f-ip', 'g-main', 'node', 'ip', 'IP', 'text', '[]', AT, AT],
      ['f-shop-ip', 'g-shop', 'node', 'ip', 'Shop IP', 'text', '[]', AT, AT],
      ['f-shop-sku', 'g-shop', 'node', 'sku', 'SKU', 'text', '[]', AT, AT],
    ],
  ),
  insert('dependencies', 'id, graph_id, source_id, target_id, type, impact_description, created_at', [
    ['d-2', 'g-shop', 'c-shop-db', 'c-shop-web', 'hard', 'first', AT],
    ['d-1', 'g-shop', 'c-shop-db', 'c-shop-web', 'hard', 'repeated', AT],
    ['d-3', 'g-shop', 'c-shop-db', 'c-shop-web', 'async', 'other type', AT],
  ]),
  insert('dependency_tags', 'id, dependency_id, tag_id', [
    ['dt-1', 'd-1', 't-shop-gold'],
    ['dt-2', 'd-2', 't-shop-gold'],
    ['dt-3', 'd-1', 't-shop-down'],
  ]),
  insert(
    'tag_schedules',
    'id, component_id, tag_id, title, description, starts_at, ends_at, created_by, created_at, updated_at',
    [['s-1', 'c-shop-db', 't-shop-down', 'Window', '', AT, AT, 'x', AT, AT]],
  ),
].join('\n')

describe.each([
  ['sqlite', openSqlite],
  ['pg', openPostgres],
] as const)('the migration to common components (%s)', (dialect, open) => {
  it(
    'keeps every component and dependency, and merges tags and custom fields',
    { timeout: 30_000 },
    async () => {
      const dir = path.resolve(process.cwd(), 'drizzle', dialect)
      const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
      const index = files.findIndex((f) => f.includes(MIGRATION))
      const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8')
      const db = open()
      try {
        for (const file of files.slice(0, index)) await db.exec(read(file))
        await db.exec(OLD_ROWS)
        // Like Drizzle, in one transaction.
        await db.exec(`BEGIN;\n${read(files[index]!)}\nCOMMIT;`)

        expect(await db.rows('SELECT id, slug FROM components ORDER BY id')).toEqual([
          ['c-db', 'db'],
          ['c-dump', 'dump'],
          ['c-lab-taken', 'web-lab'],
          ['c-lab-web', 'web-lab-c-lab-web'],
          ['c-shop-db', 'db-shop'],
          ['c-shop-dump', 'dump-shop'],
          ['c-shop-web', 'web'],
        ])
        const fields = await db.rows(
          "SELECT custom_fields_json FROM components WHERE id IN ('c-dump', 'c-shop-db', 'c-shop-dump') ORDER BY id",
        )
        expect(fields.map((row) => JSON.parse((row as [string])[0]))).toEqual([
          { 'checkin.a.upstream': 'db#run' },
          { 'checkin.run.max_age_minutes': 5, n: true },
          {
            'checkin.a.upstream': 'db-shop#run',
            'checkin.b.upstream': 'dump-shop#a',
            'checkin.c.upstream': 'web#x',
            note: '.upstream":"db#run',
          },
        ])
        expect(
          await db.rows(
            'SELECT component_id, graph_id, pos_x, pos_y FROM component_graphs WHERE pos_x IS NOT NULL ORDER BY pos_x',
          ),
        ).toEqual([
          ['c-db', 'g-main', 10, 10],
          ['c-shop-db', 'g-shop', 20, 20],
        ])
        expect(await db.rows('SELECT component_id FROM component_graphs')).toHaveLength(7)

        expect(await db.rows('SELECT id, name, alert_level FROM tags ORDER BY id')).toEqual([
          ['t-down', 'Down', 'critical'],
          ['t-shop-gold', 'Gold', null],
        ])
        expect(
          await db.rows('SELECT component_id, tag_id FROM component_tags ORDER BY component_id, tag_id'),
        ).toEqual([
          ['c-db', 't-down'],
          ['c-shop-db', 't-down'],
          ['c-shop-db', 't-shop-gold'],
        ])
        expect(await db.rows('SELECT tag_id FROM tag_schedules')).toEqual([['t-down']])
        expect(await db.rows('SELECT id, label FROM custom_fields ORDER BY id')).toEqual([
          ['f-ip', 'IP'],
          ['f-shop-sku', 'SKU'],
        ])
        expect(await db.rows('SELECT id, impact_description FROM dependencies ORDER BY id')).toEqual([
          ['d-1', 'repeated'],
          ['d-2', 'first'],
          ['d-3', 'other type'],
        ])
        expect(
          await db.rows('SELECT dependency_id, tag_id FROM dependency_tags ORDER BY dependency_id, tag_id'),
        ).toEqual([
          ['d-1', 't-down'],
          ['d-1', 't-shop-gold'],
          ['d-2', 't-shop-gold'],
        ])
      } finally {
        await db.close()
      }
    },
  )
})
