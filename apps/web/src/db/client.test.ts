import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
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

  it('rejects nested transactions instead of deadlocking', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore

    await expect(
      store.transaction(async () => {
        await store.transaction(async () => 'never')
      }),
    ).rejects.toThrow(/Nested store\.transaction/i)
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

  it('rejects :memory: paths and reports positive usedBytes on disk', async () => {
    await expect(createStore(':memory:')).rejects.toThrow(':memory:')

    const testStore = await createTestStore({ runSeed: true })
    opened.push(testStore)
    expect(await testStore.store.dialect.usedBytes()).toBeGreaterThan(0)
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
})
