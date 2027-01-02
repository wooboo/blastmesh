import { eq } from 'drizzle-orm'
import { Cause, Effect, Exit } from 'effect'
import { afterEach, describe, expect, it } from 'vitest'
import { makeRepo } from '@/server/repo'
import { DEFAULT_GRAPH_ID } from './schema'
import { createTestStore, isPglite, type TestStore } from './test-store'

const opened: Array<TestStore> = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.cleanup()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('Store', () => {
  it.skipIf(isPglite())(
    'hides uncommitted writes from concurrent reads and rolls back failures cleanly',
    async () => {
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
    },
  )

  it('rolls back failed transactions cleanly', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const now = new Date().toISOString()

    await store.transaction(async (tx) => {
      await tx.insert(store.t.tags).values({
        id: 'tag-keep',
        graphId: DEFAULT_GRAPH_ID,
        scope: 'node',
        slug: 'keep',
        name: 'Keep',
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
    })

    await expect(
      store.transaction(async (tx) => {
        await tx.insert(store.t.tags).values({
          id: 'tag-aborted',
          graphId: DEFAULT_GRAPH_ID,
          scope: 'node',
          slug: 'aborted',
          name: 'Aborted',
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
          .where(eq(store.t.tags.id, 'tag-keep'))
        throw new Error('abort tx')
      }),
    ).rejects.toThrow('abort tx')

    const remaining = await store.db.select().from(store.t.tags)
    expect(remaining.map((r) => [r.id, r.name])).toEqual([['tag-keep', 'Keep']])
  })

  it('rejects nested transactions and snapshots, but allows deferred work after they finish', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore

    await expect(
      store.transaction(async () => {
        await store.transaction(async () => 'never')
      }),
    ).rejects.toThrow(/Nested store\.transaction/i)

    await expect(
      store.transaction(async () => {
        await store.snapshot(async () => 'never')
      }),
    ).rejects.toThrow(/Nested store\.transaction/i)

    await expect(
      store.snapshot(async () => {
        await store.transaction(async () => 'never')
      }),
    ).rejects.toThrow(/Nested store\.transaction/i)

    await expect(
      store.snapshot(async () => {
        await store.snapshot(async () => 'never')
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

    let releaseAfterSnap!: () => void
    const afterSnapGate = new Promise<void>((r) => {
      releaseAfterSnap = r
    })
    let deferredSnap!: Promise<string>

    await store.snapshot(async () => {
      deferredSnap = afterSnapGate.then(() => store.snapshot(async () => 'after-snap-ok'))
    })

    releaseAfterSnap()
    await expect(deferredSnap).resolves.toBe('after-snap-ok')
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

  it('reports positive usedBytes and database clock time', async () => {
    const testStore = await createTestStore({ runSeed: true })
    opened.push(testStore)
    const { store } = testStore

    expect(await store.dialect.usedBytes()).toBeGreaterThan(0)
    const before = Date.now()
    const dbNow = await store.dialect.now(store.db)
    const after = Date.now()
    expect(dbNow).toBeGreaterThanOrEqual(before - 5_000)
    expect(dbNow).toBeLessThanOrEqual(after + 5_000)
  })

  it('detects unique constraint violations and maps them to ConflictError', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const repo = makeRepo(store)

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

  it.skipIf(isPglite())('snapshot shows one consistent moment while a writer commits', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const now = new Date().toISOString()

    await store.transaction(async (tx) => {
      await tx.insert(store.t.appSettings).values([
        { key: 'a', value: 'v1', updatedAt: now },
        { key: 'b', value: 'v1', updatedAt: now },
      ])
    })

    let firstReadDone!: () => void
    const onFirstRead = new Promise<void>((r) => {
      firstReadDone = r
    })
    let allowSecondRead!: () => void
    const waitForWriter = new Promise<void>((r) => {
      allowSecondRead = r
    })

    const snapPromise = store.snapshot(async (tx) => {
      const [a] = await tx
        .select()
        .from(store.t.appSettings)
        .where(eq(store.t.appSettings.key, 'a'))
      firstReadDone()
      await waitForWriter
      const [b] = await tx
        .select()
        .from(store.t.appSettings)
        .where(eq(store.t.appSettings.key, 'b'))
      return [a?.value, b?.value]
    })

    await onFirstRead

    const writePromise = store.transaction(async (tx) => {
      await tx
        .update(store.t.appSettings)
        .set({ value: 'v2', updatedAt: now })
        .where(eq(store.t.appSettings.key, 'a'))
      await tx
        .update(store.t.appSettings)
        .set({ value: 'v2', updatedAt: now })
        .where(eq(store.t.appSettings.key, 'b'))
    })

    // On SQLite, snapshot holds the writer queue so writePromise waits until snapPromise ends.
    // On PostgreSQL (REPEATABLE READ READ ONLY), writePromise commits immediately without blocking.
    if (process.env['BLASTMESH_TEST_DB'] === 'postgresql') {
      await writePromise
    } else {
      await sleep(10)
    }

    allowSecondRead()
    const [seenA, seenB] = await snapPromise
    await writePromise

    // Both reads inside the snapshot saw the same consistent moment (before the write).
    expect([seenA, seenB]).toEqual(['v1', 'v1'])

    // After the snapshot closes, store.db sees the committed write.
    const after = await store.db.select().from(store.t.appSettings)
    expect(after.map((r) => [r.key, r.value]).sort()).toEqual([
      ['a', 'v2'],
      ['b', 'v2'],
    ])
  })
})
