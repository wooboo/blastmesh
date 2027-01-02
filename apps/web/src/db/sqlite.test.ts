import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_RETENTION } from '@/domain/retention'
import { finishRoundTx, startRoundTx } from '@/server/jobs'
import { flushChecks, pruneHistoryTx, queueCheck, rollUpTx } from '@/server/measurements'
import { createSqliteStore } from './sqlite'

const KEY = 'probe.result.latency_ms'
const MIN = 60_000
const DAY = 24 * 60 * MIN
const START = Date.parse('2026-06-01T00:00:00Z')

describe('SQLite specifics', () => {
  it('supports :memory: via a temporary file removed on close and reports positive usedBytes', async () => {
    const spy = vi.spyOn(fs, 'mkdtempSync')
    try {
      const store = await createSqliteStore(':memory:', { runSeed: true })
      const tempDir = spy.mock.results[0]?.value as string
      expect(tempDir).toBeTruthy()
      expect(fs.existsSync(tempDir)).toBe(true)
      expect(store.liveUpdates).toBeNull()
      expect(await store.dialect.usedBytes()).toBeGreaterThan(0)
      expect((await store.db.select().from(store.t.components)).length).toBeGreaterThan(0)

      await store.close()
      expect(fs.existsSync(tempDir)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('recognizes SQLite unique constraint errors', async () => {
    const store = await createSqliteStore(':memory:', { runSeed: false })
    try {
      expect(
        store.dialect.isUniqueViolation(new Error('UNIQUE constraint failed: graphs.slug')),
      ).toBe(true)
      expect(store.dialect.isUniqueViolation(new Error('other error'))).toBe(false)
    } finally {
      await store.close()
    }
  })

  it('leaves a complete database file when the process exits without closing the store', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-exit-'))
    try {
      const before = process.listeners('exit')
      const store = await createSqliteStore(path.join(dir, 'blastmesh.db'), { runSeed: true })
      // The reader holds the WAL only once it has read something.
      await store.db.select().from(store.t.components)
      const added = process.listeners('exit').filter((l) => !before.includes(l))
      expect(added).toHaveLength(1)

      added[0]!(0)
      expect(fs.readdirSync(dir)).toEqual(['blastmesh.db'])
      expect(process.listeners('exit')).toEqual(before)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('opens an existing database without losing data', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-reopen-'))
    const dbPath = path.join(dir, 'existing.db')
    try {
      const first = await createSqliteStore(dbPath, { runSeed: true })
      const countBefore = (await first.db.select().from(first.t.components)).length
      await first.close()

      const second = await createSqliteStore(dbPath, { runSeed: true })
      const countAfter = (await second.db.select().from(second.t.components)).length
      await second.close()

      expect(countBefore).toBeGreaterThan(0)
      expect(countAfter).toBe(countBefore)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates a 0.1.0 database (0000-0007) and a 0.2.1 database (0000-0008) cleanly and does not re-run applied migrations', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-mig-compat-'))
    const migrations010 = path.join(dir, 'drizzle-0.1.0')
    const migrations021 = path.join(dir, 'drizzle-0.2.1')
    const db010Path = path.join(dir, 'v010.db')
    const db021Path = path.join(dir, 'v021.db')

    try {
      const realDrizzleDir = path.resolve(process.cwd(), 'drizzle', 'sqlite')
      const journal = JSON.parse(
        fs.readFileSync(path.join(realDrizzleDir, 'meta', '_journal.json'), 'utf8'),
      ) as {
        version: string
        dialect: string
        entries: Array<{
          idx: number
          tag: string
          version: string
          when: number
          breakpoints: boolean
        }>
      }
      const totalMigrations = journal.entries.length

      const copySubset = (targetDir: string, maxIdx: number) => {
        fs.mkdirSync(path.join(targetDir, 'meta'), { recursive: true })
        const subset = journal.entries.filter((e) => e.idx <= maxIdx)
        for (const entry of subset) {
          fs.copyFileSync(
            path.join(realDrizzleDir, `${entry.tag}.sql`),
            path.join(targetDir, `${entry.tag}.sql`),
          )
        }
        fs.writeFileSync(
          path.join(targetDir, 'meta', '_journal.json'),
          JSON.stringify({ ...journal, entries: subset }, null, 2),
        )
        return subset
      }

      const entries010 = copySubset(migrations010, 7)
      const entries021 = copySubset(migrations021, 8)
      expect(entries010).toHaveLength(8)
      expect(entries021).toHaveLength(9)

      const readApplied = (dbPath: string) => {
        const raw = new Database(dbPath, { readonly: true })
        try {
          return raw
            .prepare('SELECT id, hash, created_at FROM __drizzle_migrations ORDER BY id')
            .all() as Array<{ id: number; hash: string; created_at: number }>
        } finally {
          raw.close()
        }
      }

      // 1. Build a 0.1.0 database (migrations 0000-0007).
      const legacy = await createSqliteStore(db010Path, {
        runSeed: false,
        migrationsFolder: migrations010,
      })
      await legacy.close()

      const appliedBefore010 = readApplied(db010Path)
      expect(appliedBefore010).toHaveLength(8)

      // Insert rows directly against the 0.1.0 schema.
      const raw = new Database(db010Path)
      const createdAt = '2026-06-01T12:00:00.000Z'
      raw
        .prepare(
          `INSERT INTO components (id, slug, name, team, description, created_at, updated_at)
           VALUES ('cmp-legacy', 'legacy', 'Legacy', 'Team', '', ?, ?)`,
        )
        .run(createdAt, createdAt)
      raw
        .prepare(
          `INSERT INTO alert_notifications (id, kind, recipient_id, recipient_name, title, body, priority, created_at)
           VALUES (?, 'alert', 'default', 'Default', 'Down', 'Body', 'critical', ?)`,
        )
        .run('ntf-legacy', createdAt)
      raw
        .prepare(
          `INSERT INTO alert_deliveries (id, notification_id, channel, status, attempts, next_attempt_at, last_error, delivered_at)
           VALUES (?, 'ntf-legacy', 'ntfy', 'pending', 1, ?, 'ntfy: HTTP 500', NULL)`,
        )
        .run('dlv-legacy', createdAt)
      raw.close()

      // Open with current drizzle/sqlite: applies 0008+ and preserves rows.
      const upgraded = await createSqliteStore(db010Path, { runSeed: false })
      try {
        expect(await upgraded.db.select().from(upgraded.t.componentGraphs)).toMatchObject([
          { componentId: 'cmp-legacy', graphId: 'graph-default' },
        ])
        const [delivery] = await upgraded.db
          .select()
          .from(upgraded.t.alertDeliveries)
          .where(eq(upgraded.t.alertDeliveries.id, 'dlv-legacy'))
        expect(delivery).toMatchObject({
          id: 'dlv-legacy',
          notificationId: 'ntf-legacy',
          channel: 'ntfy',
          status: 'pending',
          attempts: 1,
          claimedUntil: null,
          lastError: 'ntfy: HTTP 500',
        })
        const round = await upgraded.transaction(async (tx) => {
          const r = await startRoundTx(tx, upgraded, 'alerts', 15_000)
          if (r) await finishRoundTx(tx, upgraded, r)
          return r
        })
        expect(round?.run).toBe(1)
        expect(await upgraded.db.select().from(upgraded.t.telegramCodes)).toEqual([])
      } finally {
        await upgraded.close()
      }

      const appliedAfter010 = readApplied(db010Path)
      expect(appliedAfter010).toHaveLength(totalMigrations)
      expect(appliedAfter010.slice(0, 8)).toEqual(appliedBefore010)

      // 2. Build a 0.2.1 database (migrations 0000-0008 from another folder path).
      const v021 = await createSqliteStore(db021Path, {
        runSeed: false,
        migrationsFolder: migrations021,
      })
      await v021.close()
      const appliedBefore021 = readApplied(db021Path)
      expect(appliedBefore021).toHaveLength(9)

      // Opening with current drizzle/sqlite applies only the new migration(s), and reopening runs nothing.
      const upgraded021 = await createSqliteStore(db021Path, { runSeed: false })
      await upgraded021.close()
      const appliedAfter021 = readApplied(db021Path)
      expect(appliedAfter021).toHaveLength(totalMigrations)
      expect(appliedAfter021.slice(0, 9)).toEqual(appliedBefore021)

      const reopened021 = await createSqliteStore(db021Path, { runSeed: false })
      await reopened021.close()
      expect(readApplied(db021Path)).toEqual(appliedAfter021)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses the freed space again instead of growing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-pages-'))
    const dbPath = path.join(dir, 'pages.db')
    const fileStore = await createSqliteStore(dbPath, { runSeed: true })
    const inspect = new Database(dbPath, { readonly: true })
    try {
      const [first] = await fileStore.db.select().from(fileStore.t.components).limit(1)
      const compId = first!.id
      const size = () => inspect.pragma('page_count', { simple: true }) as number
      const sizes: Array<number> = []
      for (let day = 0; day < 12; day++) {
        for (let ms = START + day * DAY; ms < START + (day + 1) * DAY; ms += MIN / 2) {
          queueCheck(
            {
              componentId: compId,
              values: [[KEY, Math.floor((ms - START) / (60 * MIN))]],
              statusSlugs: ['probe.status.up'],
            },
            ms,
          )
        }
        const retention = {
          ...DEFAULT_RETENTION,
          checksDays: 2,
          tiers: [{ stepMinutes: 5, keepDays: 3 }],
        }
        await flushChecks(fileStore)
        await fileStore.transaction(async (tx) => {
          await rollUpTx(tx, fileStore.t, retention, START + (day + 1) * DAY)
          await pruneHistoryTx(tx, fileStore.t, retention, START + (day + 1) * DAY)
        })
        sizes.push(size())
      }
      expect(sizes.at(-1)! - sizes[4]!).toBeLessThanOrEqual(2)
    } finally {
      inspect.close()
      await fileStore.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
