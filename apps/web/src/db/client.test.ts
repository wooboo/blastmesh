import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { Cause, Effect, Exit } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finishRoundTx, startRoundTx } from '@/server/jobs'
import { makeRepo } from '@/server/repo'
import { createStore } from './client'
import { DEFAULT_GRAPH_ID } from './schema'
import { createTestStore, type TestStore } from './test-store'

const opened: Array<TestStore> = []
afterEach(() => {
  while (opened.length > 0) opened.pop()!.cleanup()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('SQLite Store', () => {
  it('hides uncommitted writes from concurrent reads and rolls back failures cleanly', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const now = new Date().toISOString()

    await store.transaction(async (tx) => {
      await tx
        .insert(store.t.graphs)
        .values({
          id: DEFAULT_GRAPH_ID,
          slug: 'default',
          name: 'Default',
          description: '',
          layoutMode: 'dagre-lr',
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
    })

    // Open a transaction, write a row, pause, and read from store.db before commit.
    let releaseTx!: () => void
    let wroteRow!: () => void
    const wrote = new Promise<void>((r) => {
      wroteRow = r
    })
    const gate = new Promise<void>((r) => {
      releaseTx = r
    })

    const committedTx = store.transaction(async (tx) => {
      await tx.insert(store.t.tags).values({
        id: 'tag-open',
        graphId: DEFAULT_GRAPH_ID,
        scope: 'node',
        slug: 'in-flight',
        name: 'In flight',
        description: '',
        color: null,
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        computedRuleJson: null,
        alertLevel: null,
        createdAt: now,
        updatedAt: now,
      })
      wroteRow()
      await gate
    })

    await wrote
    // Reader connection must not see the uncommitted insert.
    expect(
      await store.db.select().from(store.t.tags).where(eq(store.t.tags.id, 'tag-open')),
    ).toEqual([])

    releaseTx()
    await committedTx

    // After commit, reader sees the row immediately.
    expect(
      await store.db.select().from(store.t.tags).where(eq(store.t.tags.id, 'tag-open')),
    ).toHaveLength(1)

    // A failed transaction leaves nothing behind.
    await expect(
      store.transaction(async (tx) => {
        await tx.insert(store.t.tags).values({
          id: 'tag-rolled-back',
          graphId: DEFAULT_GRAPH_ID,
          scope: 'node',
          slug: 'rolled-back',
          name: 'Rolled back',
          description: '',
          color: null,
          lineWidth: null,
          lineStyle: null,
          animationType: null,
          computedRuleJson: null,
          alertLevel: null,
          createdAt: now,
          updatedAt: now,
        })
        await tx
          .update(store.t.tags)
          .set({ name: 'Mutated' })
          .where(eq(store.t.tags.id, 'tag-open'))
        await sleep(5)
        throw new Error('abort tx')
      }),
    ).rejects.toThrow('abort tx')

    const remaining = await store.db.select().from(store.t.tags)
    expect(remaining.map((r) => [r.id, r.name])).toEqual([['tag-open', 'In flight']])
  })

  it('rejects nested transactions but allows work started inside one to run after it finishes', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore

    await expect(
      store.transaction(async () => {
        await store.transaction(async () => 'never')
      }),
    ).rejects.toThrow(/Nested store\.transaction/i)

    let releaseAfterTx!: () => void
    const afterTxGate = new Promise<void>((r) => {
      releaseAfterTx = r
    })
    let deferred!: Promise<string>

    await store.transaction(async () => {
      // Inherits the AsyncLocalStorage context, but executes its own transaction after this one ends.
      deferred = afterTxGate.then(() => store.transaction(async () => 'after-tx-ok'))
    })

    releaseAfterTx()
    await expect(deferred).resolves.toBe('after-tx-ok')
  })

  it('serializes concurrent read-modify-write transactions without losing updates', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const now = new Date().toISOString()

    await store.transaction(async (tx) => {
      await tx.insert(store.t.appSettings).values({
        key: 'counter',
        value: 0,
        updatedAt: now,
      })
    })

    await Promise.all(
      Array.from({ length: 25 }, () =>
        store.transaction(async (tx) => {
          const [row] = await tx
            .select()
            .from(store.t.appSettings)
            .where(eq(store.t.appSettings.key, 'counter'))
          await sleep(1)
          await tx
            .update(store.t.appSettings)
            .set({ value: (row!.value as number) + 1, updatedAt: now })
            .where(eq(store.t.appSettings.key, 'counter'))
        }),
      ),
    )

    const [final] = await store.db
      .select()
      .from(store.t.appSettings)
      .where(eq(store.t.appSettings.key, 'counter'))
    expect(final?.value).toBe(25)
  })

  it('supports :memory: via a temporary file removed on close and reports positive usedBytes', async () => {
    const spy = vi.spyOn(fs, 'mkdtempSync')
    try {
      const store = await createStore(':memory:', { runSeed: true })
      const tempDir = spy.mock.results[0]?.value as string
      expect(tempDir).toBeTruthy()
      expect(fs.existsSync(tempDir)).toBe(true)
      expect(await store.dialect.usedBytes()).toBeGreaterThan(0)
      expect((await store.db.select().from(store.t.components)).length).toBeGreaterThan(0)

      store.close()
      expect(fs.existsSync(tempDir)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('detects unique constraint violations and maps them to ConflictError', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const repo = makeRepo(store)

    expect(store.dialect.isUniqueViolation(new Error('UNIQUE constraint failed: graphs.slug'))).toBe(
      true,
    )
    expect(store.dialect.isUniqueViolation(new Error('other error'))).toBe(false)

    await Effect.runPromise(
      repo.createGraph({ name: 'Staging', slug: 'staging', description: '' }),
    )
    const duplicate = await Effect.runPromiseExit(
      repo.createGraph({ name: 'Staging 2', slug: 'staging', description: '' }),
    )
    expect(Exit.isFailure(duplicate)).toBe(true)
    if (Exit.isFailure(duplicate)) {
      const err = Cause.findErrorOption(duplicate.cause)
      expect(err._tag).toBe('Some')
      if (err._tag === 'Some') {
        expect(err.value._tag).toBe('ConflictError')
      }
    }
  })

  it('leaves a complete database file when the process exits without closing the store', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-exit-'))
    try {
      const before = process.listeners('exit')
      const store = await createStore(path.join(dir, 'blastmesh.db'), { runSeed: true })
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
      const first = await createStore(dbPath, { runSeed: true })
      const countBefore = (await first.db.select().from(first.t.components)).length
      first.close()

      const second = await createStore(dbPath, { runSeed: true })
      const countAfter = (await second.db.select().from(second.t.components)).length
      second.close()

      expect(countBefore).toBeGreaterThan(0)
      expect(countAfter).toBe(countBefore)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('migrates a database built from released migrations 0000-0007 and preserves its rows', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-mig0008-'))
    const oldMigrationsDir = path.join(dir, 'drizzle-0007')
    const dbPath = path.join(dir, 'legacy.db')
    try {
      const realDrizzleDir = path.resolve(process.cwd(), 'drizzle')
      fs.mkdirSync(path.join(oldMigrationsDir, 'meta'), { recursive: true })
      const journal = JSON.parse(
        fs.readFileSync(path.join(realDrizzleDir, 'meta', '_journal.json'), 'utf8'),
      ) as {
        version: string
        dialect: string
        entries: Array<{ idx: number; tag: string; version: string; when: number; breakpoints: boolean }>
      }
      const releasedEntries = journal.entries.filter((e) => e.idx <= 7)
      expect(releasedEntries).toHaveLength(8)
      for (const entry of releasedEntries) {
        fs.copyFileSync(
          path.join(realDrizzleDir, `${entry.tag}.sql`),
          path.join(oldMigrationsDir, `${entry.tag}.sql`),
        )
      }
      fs.writeFileSync(
        path.join(oldMigrationsDir, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: releasedEntries }, null, 2),
      )

      // Build and populate a database on schema 0007.
      const legacy = await createStore(dbPath, {
        runSeed: true,
        migrationsFolder: oldMigrationsDir,
      })
      const seededComponents = (await legacy.db.select().from(legacy.t.components)).length
      expect(seededComponents).toBeGreaterThan(0)
      legacy.close()

      // Insert alert_notifications and alert_deliveries directly against the 0007 schema.
      const raw = new Database(dbPath)
      const createdAt = '2026-06-01T12:00:00.000Z'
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

      // Apply the full migration set including 0008.
      const upgraded = await createStore(dbPath, { runSeed: false })
      try {
        expect((await upgraded.db.select().from(upgraded.t.components)).length).toBe(
          seededComponents,
        )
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
      } finally {
        upgraded.close()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
