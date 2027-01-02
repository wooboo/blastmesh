import { asc, sql } from 'drizzle-orm'
import { Effect, Layer } from 'effect'
import { Client } from 'pg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/domain/schema'
import { BlastMeshRepo, makeRepo } from '@/server/repo'
import { BlastMeshService, BlastMeshServiceLive, type BlastMeshServiceShape } from '@/server/service'
import type { Store } from './client'
import { createPostgresStore } from './postgres'
import { DEFAULT_GRAPH_ID } from './schema'
import {
  createStorePair,
  createTempPostgresDatabase,
  createTestStore,
  isPglite,
  testDatabaseUrl,
} from './test-store'

const admin: SessionUser = {
  sub: 'u-admin',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  groups: ['blastmesh-admins'],
  authMode: 'oidc',
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

function makeRunner(store: Store) {
  const layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(store))),
  )
  return <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        return yield* fn(yield* BlastMeshService)
      }).pipe(Effect.provide(layer)),
    )
}

describe('PostgreSQL specifics and cross-database compatibility', () => {
  it('sorts text in C (byte) order matching SQLite', async () => {
    const testStore = await createTestStore({ runSeed: false, dialect: 'postgresql' })
    cleanups.push(testStore.cleanup)
    const { store } = testStore
    const now = new Date().toISOString()

    const names = ['b', 'A', 'a_1', 'B', 'a', 'a-1']
    await store.transaction(async (tx) => {
      await tx.insert(store.t.tags).values(
        names.map((name, i) => ({
          id: `tag-sort-${i}`,
          graphId: DEFAULT_GRAPH_ID,
          scope: 'node' as const,
          slug: `slug-${i}`,
          name,
          description: '',
          color: null,
          lineWidth: null,
          lineStyle: null,
          animationType: null,
          computedRuleJson: null,
          alertLevel: null,
          createdAt: now,
          updatedAt: now,
        })),
      )
    })

    const rows = await store.db
      .select({ name: store.t.tags.name })
      .from(store.t.tags)
      .orderBy(asc(store.t.tags.name))
    expect(rows.map((r) => r.name)).toEqual(['A', 'B', 'a', 'a-1', 'a_1', 'b'])
  })

  it('exports a graph from SQLite into PostgreSQL and back with identical content', async () => {
    const sqliteTest = await createTestStore({ runSeed: true, dialect: 'sqlite' })
    cleanups.push(sqliteTest.cleanup)
    const pgTest = await createTestStore({ runSeed: false, dialect: 'postgresql' })
    cleanups.push(pgTest.cleanup)

    const runSqlite = makeRunner(sqliteTest.store)
    const runPg = makeRunner(pgTest.store)

    // Add a tag schedule on SQLite so every exported entity kind is exercised.
    const snapBefore = await runSqlite((s) => s.getMeshSnapshot(admin))
    const comp = snapBefore.components[0]!
    const manualTag = snapBefore.tags.find((t) => t.scope === 'node' && t.computedRule === null)!
    await runSqlite((s) =>
      s.createTagSchedule(admin, {
        componentId: comp.id,
        tagId: manualTag.id,
        title: 'Planned maintenance',
        description: 'Database upgrade',
        startsAt: '2027-02-01T01:00:00.000Z',
        endsAt: '2027-02-01T03:00:00.000Z',
        externalRef: 'CHG-100',
      }),
    )

    const fromSqlite = await runSqlite((s) => s.exportGraph({ includeEvents: true }))
    await runPg((s) => s.importGraph(admin, { json: JSON.stringify(fromSqlite) }))
    const fromPg = await runPg((s) => s.exportGraph({ includeEvents: true }))

    const stripMeta = (g: typeof fromSqlite) => ({
      ...g,
      exportedAt: '',
      tags: [...g.tags].sort((a, b) => `${a.scope}:${a.slug}`.localeCompare(`${b.scope}:${b.slug}`)),
      customFields: [...g.customFields].sort((a, b) =>
        `${a.scope}:${a.key}`.localeCompare(`${b.scope}:${b.key}`),
      ),
      components: [...g.components].sort((a, b) => a.slug.localeCompare(b.slug)),
      dependencies: [...g.dependencies].sort((a, b) =>
        `${a.source}:${a.target}:${a.type}:${a.impactDescription}`.localeCompare(
          `${b.source}:${b.target}:${b.type}:${b.impactDescription}`,
        ),
      ),
      events: g.events
        ? [...g.events].sort((a, b) =>
            `${a.component}:${a.startsAt}:${a.title}`.localeCompare(
              `${b.component}:${b.startsAt}:${b.title}`,
            ),
          )
        : null,
      tagSchedules: g.tagSchedules
        ? [...g.tagSchedules].sort((a, b) =>
            `${a.component}:${a.tag}:${a.startsAt}`.localeCompare(
              `${b.component}:${b.tag}:${b.startsAt}`,
            ),
          )
        : undefined,
    })

    expect(stripMeta(fromPg)).toEqual(stripMeta(fromSqlite))

    // Mutate on PostgreSQL, export, and import into a fresh SQLite database.
    await runPg((s) =>
      s.createNodeForApi(admin, {
        slug: 'pg-only-service',
        name: 'PG Service',
        team: 'Platform',
        description: 'Added on PostgreSQL',
        tier: 1,
        tags: [],
        customFields: { region: 'eu-central-1', retries: 3, enabled: true },
      }),
    )
    const fromPgUpdated = await runPg((s) => s.exportGraph({ includeEvents: true }))

    const sqliteTarget = await createTestStore({ runSeed: false, dialect: 'sqlite' })
    cleanups.push(sqliteTarget.cleanup)
    const runSqliteTarget = makeRunner(sqliteTarget.store)
    await runSqliteTarget((s) => s.importGraph(admin, { json: JSON.stringify(fromPgUpdated) }))
    const roundTripped = await runSqliteTarget((s) => s.exportGraph({ includeEvents: true }))

    expect(stripMeta(roundTripped)).toEqual(stripMeta(fromPgUpdated))
  })

  it('loses no updates across 30 simultaneous status reports sent through two PostgreSQL stores', async () => {
    const pair = await createStorePair(() => Date.now(), { runSeed: false, dialect: 'postgresql' })
    cleanups.push(pair.cleanup)
    const runA = makeRunner(pair.storeA)
    const runB = makeRunner(pair.storeB)

    await runA((s) =>
      s.createNodeForApi(admin, {
        slug: 'shared-api',
        name: 'Shared API',
        team: 'Platform',
        description: '',
        tier: 0,
        tags: [],
        customFields: { region: 'eu-west-1' },
      }),
    )

    const count = 30
    await Promise.all(
      Array.from({ length: count }, (_, i) =>
        (i % 2 === 0 ? runA : runB)((s) =>
          s.applyNodeProbeStatus(admin, {
            slug: 'shared-api',
            statusTag: 'probe.status.up',
            managedTags: ['probe.status.up', 'probe.status.down'],
            autoCreateTag: {
              name: 'Probe Up',
              description: 'Healthy',
              color: '#16a34a',
              lineWidth: null,
              lineStyle: null,
            },
            customFields: { [`report_${i}`]: i },
          }),
        ),
      ),
    )

    const node = await runB((s) => s.getNodeForApi('shared-api'))
    expect(node.tags).toEqual(['probe.status.up'])
    expect(node.customFields['region']).toBe('eu-west-1')
    for (let i = 0; i < count; i++) {
      expect(node.customFields[`report_${i}`]).toBe(i)
    }
  })

  it.skipIf(isPglite())(
    'starts two stores simultaneously on an empty PostgreSQL database with one set of tables and seed data',
    async () => {
      const adminUrl = testDatabaseUrl()!
      const tempDb = await createTempPostgresDatabase(adminUrl)
      cleanups.push(tempDb.drop)

      const [storeA, storeB] = await Promise.all([
        createPostgresStore(tempDb.url, { runSeed: true }),
        createPostgresStore(tempDb.url, { runSeed: true }),
      ])
      cleanups.push(() => storeB.close())
      cleanups.push(() => storeA.close())

      const [componentsA, componentsB, graphsA, tagsA] = await Promise.all([
        storeA.db.select().from(storeA.t.components),
        storeB.db.select().from(storeB.t.components),
        storeA.db.select().from(storeA.t.graphs),
        storeA.db.select().from(storeA.t.tags),
      ])
      expect(graphsA).toHaveLength(1)
      expect(componentsA).toHaveLength(14)
      expect(componentsB).toHaveLength(14)
      expect(tagsA.length).toBeGreaterThan(0)
    },
  )

  it.skipIf(isPglite())(
    'sets a 30 s idle timeout in write transactions and survives a terminated idle connection',
    async () => {
      const adminUrl = testDatabaseUrl()!
      const tempDb = await createTempPostgresDatabase(adminUrl)
      cleanups.push(tempDb.drop)

      const store = await createPostgresStore(tempDb.url, { runSeed: false })
      cleanups.push(() => store.close())

      const [timeoutRow] = await store.transaction((tx) =>
        tx
          .select({
            timeout: sql<string>`current_setting('idle_in_transaction_session_timeout')`,
          })
          .from(sql`(values (1)) as _cfg`),
      )
      expect(timeoutRow?.timeout).toBe('30s')

      const [pidRow] = await store.db
        .select({ pid: sql<number>`pg_backend_pid()`.mapWith(Number) })
        .from(sql`(values (1)) as _pid`)
      const idlePid = pidRow!.pid

      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const killer = new Client({ connectionString: adminUrl })
        await killer.connect()
        try {
          await killer.query('SELECT pg_terminate_backend($1)', [idlePid])
        } finally {
          await killer.end()
        }

        // Wait for the pool's idle client error event to arrive and be handled.
        await vi.waitFor(() => {
          expect(errSpy).toHaveBeenCalledWith('[db] PostgreSQL client error:', expect.any(String))
        })

        // Subsequent queries open a fresh connection cleanly.
        const graphs = await store.db.select().from(store.t.graphs)
        expect(graphs).toHaveLength(1)
      } finally {
        errSpy.mockRestore()
      }
    },
  )

  it.skipIf(isPglite())(
    'survives a connection terminated mid-transaction without uncaught errors, rolls back, and recovers',
    async () => {
      const adminUrl = testDatabaseUrl()!
      const tempDb = await createTempPostgresDatabase(adminUrl)
      cleanups.push(tempDb.drop)

      const store = await createPostgresStore(tempDb.url, { runSeed: false })
      cleanups.push(() => store.close())

      const now = new Date().toISOString()
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await expect(
          store.transaction(async (tx) => {
            await tx.insert(store.t.appSettings).values({
              key: 'aborted-tx',
              value: 'should-not-persist',
              updatedAt: now,
            })
            const [pidRow] = await tx
              .select({ pid: sql<number>`pg_backend_pid()`.mapWith(Number) })
              .from(sql`(values (1)) as _txpid`)

            // Terminate this checked-out connection while idle between two queries of the transaction.
            const killer = new Client({ connectionString: adminUrl })
            await killer.connect()
            try {
              await killer.query('SELECT pg_terminate_backend($1)', [pidRow!.pid])
            } finally {
              await killer.end()
            }

            // Give the server's FATAL + socket close a moment to arrive before the next query.
            await new Promise((r) => setTimeout(r, 100))

            await tx.insert(store.t.appSettings).values({
              key: 'aborted-tx-2',
              value: 'never-reached',
              updatedAt: now,
            })
          }),
        ).rejects.toThrow()

        // Nothing from the terminated transaction was saved.
        expect(await store.db.select().from(store.t.appSettings)).toEqual([])

        // The next transaction opens a fresh connection and commits cleanly.
        await store.transaction(async (tx) => {
          await tx.insert(store.t.appSettings).values({
            key: 'after-recovery',
            value: 'ok',
            updatedAt: now,
          })
        })
        const rows = await store.db.select().from(store.t.appSettings)
        expect(rows.map((r) => [r.key, r.value])).toEqual([['after-recovery', 'ok']])
      } finally {
        errSpy.mockRestore()
      }
    },
  )

  it.skipIf(isPglite())(
    'delivers live updates between two PostgreSQL stores, reconnects when LISTEN is dropped, and stops on close',
    async () => {
      const adminUrl = testDatabaseUrl()!
      const tempDb = await createTempPostgresDatabase(adminUrl)
      cleanups.push(tempDb.drop)

      const urlWithName = (name: string) => {
        const u = new URL(tempDb.url)
        u.searchParams.set('application_name', name)
        return u.toString()
      }

      const storeA = await createPostgresStore(urlWithName('live-a'), { runSeed: false })
      cleanups.push(() => storeA.close())
      const storeB = await createPostgresStore(urlWithName('live-b'), { runSeed: false })
      cleanups.push(() => storeB.close())

      expect(storeA.liveUpdates).not.toBeNull()
      expect(storeB.liveUpdates).not.toBeNull()

      const received: Array<string> = []
      let reconnects = 0
      storeB.liveUpdates!.listen(
        (payload) => received.push(payload),
        () => {
          reconnects++
        },
      )

      const admin = new Client({ connectionString: adminUrl })
      await admin.connect()
      cleanups.push(() => admin.end())

      // Wait until storeB's LISTEN client is connected.
      let listenPid = 0
      await vi.waitFor(async () => {
        const { rows } = await admin.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND application_name = 'live-b' AND query ILIKE 'LISTEN%'`,
          [tempDb.dbName],
        )
        expect(rows).toHaveLength(1)
        listenPid = rows[0]!.pid
      })

      await storeA.liveUpdates!.send('{"msg":"first"}')
      await vi.waitFor(() => {
        expect(received).toContain('{"msg":"first"}')
      })
      expect(reconnects).toBe(0)

      // Drop the LISTEN connection from the server side and verify reconnect + onReconnect.
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await admin.query('SELECT pg_terminate_backend($1)', [listenPid])
        await vi.waitFor(
          () => {
            expect(reconnects).toBe(1)
          },
          { timeout: 5_000 },
        )
      } finally {
        errSpy.mockRestore()
      }

      await storeA.liveUpdates!.send('{"msg":"after-reconnect"}')
      await vi.waitFor(() => {
        expect(received).toContain('{"msg":"after-reconnect"}')
      })

      // Closing storeB ends its LISTEN connection too.
      await storeB.close()
      await vi.waitFor(async () => {
        const { rows } = await admin.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND application_name = 'live-b'`,
          [tempDb.dbName],
        )
        expect(rows).toHaveLength(0)
      })
    },
  )
})
