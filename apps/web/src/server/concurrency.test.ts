import { Cause, Effect, Exit, Layer } from 'effect'
import { afterEach, describe, expect, it } from 'vitest'
import type { Store } from '@/db/client'
import { createTestStore, type TestStore } from '@/db/test-store'
import { DEFAULT_RETENTION } from '@/domain/retention'
import type { SessionUser } from '@/domain/schema'
import { changeRetention, runMaintenanceTick } from './history-maintenance'
import { flushChecks, hasPendingChecks, listChecksTx, queueCheck } from './measurements'
import { subscribeMeshEvents } from './realtime'
import { BlastMeshRepo, makeRepo } from './repo'
import {
  BlastMeshService,
  BlastMeshServiceLive,
  type BlastMeshServiceShape,
} from './service'

const admin: SessionUser = {
  sub: 'u-admin',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  groups: ['blastmesh-admins'],
  authMode: 'oidc',
}

const NODE = { name: 'Node', team: 'Core', description: '', tier: 1, tags: [], customFields: {} } as const
const LATENCY = 'probe.result.latency_ms'
const PATCH = { tags: null, addTags: null, removeTags: null } as const

const opened: Array<TestStore> = []
afterEach(async () => {
  for (const { store, cleanup } of opened.splice(0)) {
    // The waiting checks are global and must not reach the next test.
    await flushChecks(store)
    await cleanup()
  }
})

async function setup(options?: { readonly now?: () => number }) {
  const testStore = await createTestStore({ runSeed: false, now: options?.now })
  opened.push(testStore)
  const layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(testStore.store))),
  )
  return {
    store: testStore.store,
    cleanup: async () => {
      const idx = opened.indexOf(testStore)
      if (idx !== -1) opened.splice(idx, 1)
      await flushChecks(testStore.store)
      await testStore.cleanup()
    },
    run: <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          return yield* fn(yield* BlastMeshService)
        }).pipe(Effect.provide(layer)),
      ),
    runExit: <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
      Effect.runPromiseExit(
        Effect.gen(function* () {
          return yield* fn(yield* BlastMeshService)
        }).pipe(Effect.provide(layer)),
      ),
  }
}

describe('atomic component and edge updates under concurrency', () => {
  it('loses no custom fields when many status reports arrive simultaneously for one component', async () => {
    const { run } = await setup()
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'api-gateway',
        name: 'API Gateway',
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
        run((s) =>
          s.applyNodeProbeStatus(admin, {
            slug: 'api-gateway',
            statusTag: 'probe.status.up',
            managedTags: ['probe.status.up', 'probe.status.down'],
            autoCreateTag: {
              name: 'Probe Up',
              description: 'Healthy',
              color: '#16a34a',
              lineWidth: null,
              lineStyle: null,
            },
            customFields: { [`worker_${i}`]: i },
          }),
        ),
      ),
    )

    const node = await run((s) => s.getNodeForApi('api-gateway'))
    expect(node.tags).toEqual(['probe.status.up'])
    expect(node.customFields['region']).toBe('eu-west-1')
    for (let i = 0; i < count; i++) {
      expect(node.customFields[`worker_${i}`]).toBe(i)
    }
  })

  it('preserves all jobs, tags, probe status, and mute flag when reported concurrently', async () => {
    const { run } = await setup()
    const created = await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'cloud',
        name: 'Cloud',
        team: 'Infra',
        description: '',
        tier: 1,
        tags: [],
        customFields: {
          'checkin.backup.max_age_minutes': 60,
          'checkin.backup.tag': 'backup.failing',
          'checkin.vuln.max_age_minutes': 60,
          'checkin.sync.max_age_minutes': 60,
          'checkin.audit.max_age_minutes': 60,
        },
      }),
    )

    await Promise.all([
      run((s) =>
        s.recordCheckin({
          slug: 'cloud',
          job: 'backup',
          status: 'fail',
          message: 'backup exit 1',
        }),
      ),
      run((s) =>
        s.recordCheckin({
          slug: 'cloud',
          job: 'vuln',
          status: 'fail',
          tag: 'vulnerability.exploited',
          message: 'cve found',
        }),
      ),
      run((s) =>
        s.recordCheckin({
          slug: 'cloud',
          job: 'sync',
          status: 'fail',
          message: 'sync timed out',
        }),
      ),
      run((s) =>
        s.recordCheckin({
          slug: 'cloud',
          job: 'audit',
          status: 'ok',
          durationSeconds: 12,
        }),
      ),
      run((s) =>
        s.applyNodeProbeStatus(admin, {
          slug: 'cloud',
          statusTag: 'probe.status.up',
          managedTags: ['probe.status.up', 'probe.status.down'],
          autoCreateTag: {
            name: 'Probe Up',
            description: 'Healthy',
            color: '#16a34a',
            lineWidth: null,
            lineStyle: null,
          },
          customFields: { 'probe.result.latency_ms': 25 },
        }),
      ),
      run((s) => s.setAlertsMuted(admin, { componentId: created.id, muted: true })),
    ])

    const node = await run((s) => s.getNodeForApi('cloud'))
    expect(node.tags).toEqual([
      'alerts-muted',
      'backup.failing',
      'job.failing',
      'probe.status.up',
      'vulnerability.exploited',
    ])
    expect(node.customFields).toMatchObject({
      'checkin.backup.last_status': 'fail',
      'checkin.backup.message': 'backup exit 1',
      'checkin.vuln.last_status': 'fail',
      'checkin.vuln.message': 'cve found',
      'checkin.sync.last_status': 'fail',
      'checkin.sync.message': 'sync timed out',
      'checkin.audit.last_status': 'ok',
      'checkin.audit.duration_seconds': 12,
      'probe.result.latency_ms': 25,
    })
  })

  it('keeps concurrent edge tag and custom field patches intact', async () => {
    const { run } = await setup()
    await run((s) =>
      s.createTag(admin, {
        scope: 'dependency',
        slug: 'tech',
        name: 'Tech',
        description: '',
        color: null,
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        computedRule: null,
      }),
    )
    await run((s) =>
      s.createTag(admin, {
        scope: 'dependency',
        slug: 'biz',
        name: 'Biz',
        description: '',
        color: null,
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        computedRule: null,
      }),
    )
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'src',
        name: 'Source',
        team: 'A',
        description: '',
        tier: 0,
        tags: [],
        customFields: {},
      }),
    )
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'dst',
        name: 'Target',
        team: 'B',
        description: '',
        tier: 1,
        tags: [],
        customFields: {},
      }),
    )
    const edge = await run((s) =>
      s.createEdgeForApi(admin, {
        source: 'src',
        target: 'dst',
        type: 'hard',
        impactDescription: 'breaks',
        tags: [],
      }),
    )

    await Promise.all([
      run((s) =>
        s.patchEdgeMeta(admin, {
          id: edge.id,
          tags: null,
          addTags: ['tech'],
          removeTags: null,
          customFields: { protocol: 'gRPC' },
        }),
      ),
      run((s) =>
        s.patchEdgeMeta(admin, {
          id: edge.id,
          tags: null,
          addTags: ['biz'],
          removeTags: null,
          customFields: { timeout_ms: 500 },
        }),
      ),
    ])

    const [after] = await run((s) => s.listEdgesForApi())
    expect(after?.tags).toEqual(['biz', 'tech'])
    expect(after?.customFields).toEqual({ protocol: 'gRPC', timeout_ms: 500 })
  })

  it('does not lose a probe tag when patchNodeMeta adds another tag concurrently', async () => {
    const { run } = await setup()
    await run((s) =>
      s.createTag(admin, {
        scope: 'node',
        slug: 'critical',
        name: 'Critical',
        description: '',
        color: '#dc2626',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        computedRule: null,
      }),
    )
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'ledger',
        name: 'Ledger',
        team: 'Core',
        description: '',
        tier: 0,
        tags: [],
        customFields: {},
      }),
    )

    await Promise.all([
      run((s) =>
        s.applyNodeProbeStatus(admin, {
          slug: 'ledger',
          statusTag: 'probe.status.down',
          managedTags: ['probe.status.up', 'probe.status.down'],
          autoCreateTag: {
            name: 'Probe Down',
            description: 'Down',
            color: '#ef4444',
            lineWidth: 4,
            lineStyle: 'solid',
          },
          customFields: { 'probe.result.error': 'timeout' },
        }),
      ),
      run((s) =>
        s.patchNodeMeta(admin, {
          slug: 'ledger',
          tags: null,
          addTags: ['critical'],
          removeTags: null,
          customFields: { owner: 'ops' },
        }),
      ),
    ])

    const node = await run((s) => s.getNodeForApi('ledger'))
    expect(node.tags).toEqual(['critical', 'probe.status.down'])
    expect(node.customFields).toEqual({
      'probe.result.error': 'timeout',
      owner: 'ops',
    })
  })

  it('never overwrites a check-in that arrives while overdue jobs are marked', async () => {
    const { run } = await setup()
    const slugs = Array.from({ length: 10 }, (_, i) => `nightly-${i}`)
    const old = new Date(Date.now() - 3 * 3_600_000).toISOString()
    for (const slug of slugs) {
      await run((s) =>
        s.createNodeForApi(admin, {
          slug,
          name: slug,
          team: 'Jobs',
          description: '',
          tier: 1,
          tags: [],
          customFields: {
            'checkin.max_age_minutes': 60,
            'checkin.last_at': old,
            'checkin.sync.max_age_minutes': 60,
            'checkin.sync.last_at': old,
          },
        }),
      )
    }

    await Promise.all([
      run((s) => s.markOverdueCheckins(Date.now())),
      ...slugs.flatMap((slug) => [
        run((s) => s.recordCheckin({ slug, status: 'ok' })),
        run((s) => s.recordCheckin({ slug, job: 'sync', status: 'ok' })),
      ]),
    ])

    for (const slug of slugs) {
      const node = await run((s) => s.getNodeForApi(slug))
      expect(node.tags).toEqual(['probe.status.up'])
      expect(node.customFields).toMatchObject({
        'checkin.last_status': 'ok',
        'checkin.sync.last_status': 'ok',
      })
    }
  })

  it('returns each patchNodeMeta its own committed state and never crashes against a concurrent delete', async () => {
    const { run, runExit } = await setup()
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'patched-node',
        name: 'Patched',
        team: 'Core',
        description: '',
        tier: 1,
        tags: [],
        customFields: {},
      }),
    )

    const [r1, r2] = await Promise.all([
      run((s) =>
        s.patchNodeMeta(admin, {
          slug: 'patched-node',
          tags: null,
          addTags: null,
          removeTags: null,
          customFields: { step: 1 },
        }),
      ),
      run((s) =>
        s.patchNodeMeta(admin, {
          slug: 'patched-node',
          tags: null,
          addTags: null,
          removeTags: null,
          customFields: { step: 2 },
        }),
      ),
    ])
    expect([r1.customFields['step'], r2.customFields['step']].sort()).toEqual([1, 2])

    // Concurrent patch + delete across several nodes: patch either returns the node or NotFoundError.
    for (let i = 0; i < 10; i++) {
      const slug = `race-del-${i}`
      await run((s) =>
        s.createNodeForApi(admin, {
          slug,
          name: slug,
          team: 'Core',
          description: '',
          tier: 1,
          tags: [],
          customFields: {},
        }),
      )
      const [patchExit] = await Promise.all([
        runExit((s) =>
          s.patchNodeMeta(admin, {
            slug,
            tags: null,
            addTags: null,
            removeTags: null,
            customFields: { v: i },
          }),
        ),
        runExit((s) => s.deleteNode(admin, slug)),
      ])
      if (Exit.isFailure(patchExit)) {
        const err = Cause.findErrorOption(patchExit.cause)
        expect(err._tag).toBe('Some')
        if (err._tag === 'Some') expect(err.value._tag).toBe('NotFoundError')
      } else {
        expect(patchExit.value.slug).toBe(slug)
      }
    }
  })

  it('rejects duplicate edges when three identical createEdgeForApi calls arrive at once', async () => {
    const { run, runExit } = await setup()
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'a',
        name: 'A',
        team: 'T',
        description: '',
        tier: 0,
        tags: [],
        customFields: {},
      }),
    )
    await run((s) =>
      s.createNodeForApi(admin, {
        slug: 'b',
        name: 'B',
        team: 'T',
        description: '',
        tier: 1,
        tags: [],
        customFields: {},
      }),
    )

    const exits = await Promise.all(
      Array.from({ length: 3 }, () =>
        runExit((s) =>
          s.createEdgeForApi(admin, {
            source: 'a',
            target: 'b',
            type: 'hard',
            impactDescription: 'breaks',
            tags: [],
          }),
        ),
      ),
    )

    const successes = exits.filter(Exit.isSuccess)
    const conflicts = exits.filter((e) => {
      if (!Exit.isFailure(e)) return false
      const err = Cause.findErrorOption(e.cause)
      return err._tag === 'Some' && err.value._tag === 'ConflictError'
    })
    expect(successes).toHaveLength(1)
    expect(conflicts).toHaveLength(2)
    expect(await run((s) => s.listEdgesForApi())).toHaveLength(1)
  })

  it('deletes a node once and tells the competing request that it is missing', async () => {
    const { run, runExit } = await setup()
    await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    const reasons: Array<string> = []
    const unsubscribe = subscribeMeshEvents((e) => reasons.push(e.reason))
    const exits = await Promise.all([
      runExit((s) => s.deleteNode(admin, 'web')),
      runExit((s) => s.deleteNode(admin, 'web')),
    ])
    unsubscribe()
    expect(exits.filter(Exit.isSuccess)).toHaveLength(1)
    const failed = exits.find(Exit.isFailure)!
    expect(Cause.findErrorOption(failed.cause)).toMatchObject({ value: { _tag: 'NotFoundError' } })
    expect(reasons).toEqual(['component:deleted:web'])
  })

  it('reads the history of a mesh and its current state from the same moment', async () => {
    const { run } = await setup()
    await run((s) =>
      s.createNodeForApi(admin, { ...NODE, slug: 'web', customFields: { region: 'a' } }),
    )
    const [history] = await Promise.all([
      run((s) =>
        s.getMeshHistory({ graph: 'default', startMs: null, endMs: null, tags: [], fields: ['region'] }),
      ),
      run((s) => s.patchNodeMeta(admin, { ...PATCH, slug: 'web', customFields: { region: 'b' } })),
    ])
    const [web] = history.components
    const sawPatch = web!.entries.some((e) => e.kind === 'fields')
    expect(web!.fields['region']).toBe(sawPatch ? 'b' : 'a')
  })

  it('shows a new node together with the entry of its creation', async () => {
    const { run, store } = await setup()
    const creating = run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    for (let i = 0; i < 1_000; i++) {
      if ((await store.db.select().from(store.t.components)).length > 0) break
    }
    const entries = await store.db.select().from(store.t.componentHistory)
    await creating
    expect(entries.map((e) => [e.kind, e.actor])).toEqual([['created', 'Admin']])
  })

  it('reads a graph and its contents from the same moment', async () => {
    const { run } = await setup()
    const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    await run((s) =>
      s.saveComponentPositions(admin, { positions: [{ componentId: id, x: 1, y: 2 }], clearAll: false }),
    )
    const [snapshot] = await Promise.all([
      run((s) => s.getMeshSnapshot(admin, 'default')),
      run((s) => s.saveComponentPositions(admin, { positions: [], clearAll: true, layoutMode: 'grid' })),
    ])
    expect([
      ['dagre-lr', 1],
      ['grid', null],
    ]).toContainEqual([snapshot.graph.layoutMode, snapshot.components[0]!.posX])

    const second = await run((s) =>
      s.createGraph(admin, { name: 'Second', slug: 'second', description: '' }),
    )
    await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'worker', graphSlug: 'second' }))
    const [exported, nodes] = await Promise.all([
      run((s) => s.exportGraph({ graphSlug: 'second' })),
      run((s) => s.listNodesForApi('second')),
      run((s) => s.deleteGraph(admin, second.id)),
    ])
    // The graph as it was, or the default one once it is gone; never an empty one.
    expect(['worker', 'web']).toContain(exported.components[0]?.slug)
    expect(['worker', 'web']).toContain(nodes[0]?.slug)
  })

  it('never answers the creation of a node with a node of another graph', async () => {
    const { run, runExit } = await setup()
    await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    let createdCount = 0
    for (let i = 0; i < 10; i++) {
      const second = await run((s) =>
        s.createGraph(admin, { name: 'Second', slug: 'second', description: '' }),
      )
      const [created] = await Promise.all([
        runExit((s) =>
          s.createNodeForApi(admin, { ...NODE, name: 'Other', slug: 'web', graphSlug: 'second' }),
        ),
        // Deletes the graph a little later each time.
        (async () => {
          for (let n = 0; n < i; n++) await run((s) => s.listGraphs())
          await run((s) => s.deleteGraph(admin, second.id))
        })(),
      ])
      if (Exit.isSuccess(created)) {
        createdCount++
        expect(created.value.name).toBe('Other')
      } else {
        const error = Cause.findErrorOption(created.cause)
        expect(['NotFoundError', 'DbError']).toContain(error._tag === 'Some' && error.value._tag)
      }
    }
    expect(createdCount).toBeGreaterThan(0)
  })

  it('leaves nothing behind in a graph that is being deleted', async () => {
    const { run, runExit, store } = await setup()
    await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    const json = JSON.stringify(await run((s) => s.exportGraph()))
    const { t } = store
    const changes = [
      (s: BlastMeshServiceShape) =>
        Effect.asVoid(
          s.createNodeForApi(admin, { ...NODE, slug: 'other', graphSlug: 'second' }),
        ),
      (s: BlastMeshServiceShape, graphId: string) =>
        Effect.asVoid(s.importGraph(admin, { graphId, json })),
      (s: BlastMeshServiceShape) => Effect.asVoid(s.markOverdueCheckins(Date.now())),
      (s: BlastMeshServiceShape, graphId: string) =>
        Effect.asVoid(
          s.createTag(admin, {
            graphId,
            scope: 'node',
            slug: 'other',
            name: 'Other',
            description: '',
            color: null,
            lineWidth: null,
            lineStyle: null,
            animationType: null,
            computedRule: null,
          }),
        ),
      (s: BlastMeshServiceShape, graphId: string) =>
        Effect.asVoid(
          s.createCustomField(admin, {
            graphId,
            scope: 'node',
            key: 'other',
            label: 'Other',
            fieldType: 'text',
            options: [],
            showOnGraph: false,
            computedRule: null,
          }),
        ),
    ]
    for (const change of changes) {
      for (let i = 0; i < 12; i++) {
        const second = await run((s) =>
          s.createGraph(admin, { name: 'Second', slug: 'second', description: '' }),
        )
        await run((s) =>
          s.createNodeForApi(admin, {
            ...NODE,
            slug: 'nightly',
            graphSlug: 'second',
            customFields: { 'checkin.sync.max_age_minutes': 5 },
          }),
        )
        const [, changed] = await Promise.all([
          // Deletes the graph first, then a little later each time.
          (async () => {
            for (let n = 0; n < i; n++) await run((s) => s.listGraphs())
            await run((s) => s.deleteGraph(admin, second.id))
          })(),
          runExit((s) => change(s, second.id)),
        ])
        if (Exit.isFailure(changed)) {
          expect(Cause.findErrorOption(changed.cause)).toMatchObject({
            value: { _tag: 'NotFoundError' },
          })
        }
        for (const table of [t.components, t.tags, t.customFields]) {
          const rows = await store.db.select({ graphId: table.graphId }).from(table)
          expect(rows.filter((row) => row.graphId === second.id)).toEqual([])
        }
      }
    }
  })

  it('shows a status together with its check in every history', async () => {
    const { run, store } = await setup()
    const repo = makeRepo(store)
    const period = { startMs: null, endMs: null }
    for (let i = 0; i < 12; i++) {
      const slug = `node-${i}`
      const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug }))
      const report = () =>
        Effect.runPromise(
          repo.changeComponent({ id }, () => ({
            customFields: { [LATENCY]: 25, 'probe.result.http_status': 200 },
            history: { actor: 'probe', probe: true },
            check: { values: [[LATENCY, 25]], statusSlugs: [] },
          })),
        )
      const read = async () => {
        const node = await run((s) => s.getNodeHistory({ componentId: id, ...period }))
        return [
          node.entries.some((e) => e.kind === 'probe'),
          node.checks.length === 1,
          node.series[LATENCY]?.length === 1,
        ]
      }
      const readMesh = async () => {
        const mesh = await run((s) =>
          s.getMeshHistory({ graph: 'default', ...period, tags: [], fields: [LATENCY] }),
        )
        const node = mesh.components.find((c) => c.slug === slug)
        return [node?.fields[LATENCY] === 25, node?.series[LATENCY]?.length === 1]
      }
      const later = async <A>(steps: number, f: () => Promise<A>) => {
        for (let n = 0; n < steps; n++) await Promise.resolve()
        return f()
      }
      // First the history starts a little later each time, then the report.
      const [, node, mesh] = await Promise.all([
        later(Math.max(0, 6 - i) * 3, report),
        later(Math.max(0, i - 6) * 3, read),
        later(Math.max(0, i - 6) * 3, readMesh),
      ])
      for (const seen of [node, mesh]) {
        expect(new Set(seen).size, JSON.stringify(seen)).toBe(1)
      }
      expect(await read()).toEqual([true, true, true])
      expect(await readMesh()).toEqual([true, true])
    }
  })

  it('shows the checks that still wait to be written', async () => {
    const { run } = await setup()
    const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    queueCheck({ componentId: id, values: [[LATENCY, 25]], statusSlugs: [] })
    const mesh = await run((s) =>
      s.getMeshHistory({
        graph: 'default',
        startMs: null,
        endMs: null,
        tags: [],
        fields: [LATENCY],
      }),
    )
    expect(mesh.components[0]?.series[LATENCY]).toHaveLength(1)
    queueCheck(
      { componentId: id, values: [[LATENCY, 30]], statusSlugs: [] },
      Date.now() - 10_000,
    )
    const node = await run((s) =>
      s.getNodeHistory({ componentId: id, startMs: null, endMs: null }),
    )
    expect(node.checks.map((c) => c.value)).toEqual([25, 30])
  })

  it('shows changes and measurements of the same age while less history is being kept', async () => {
    for (let i = 0; i < 10; i++) {
      const { run, store, cleanup } = await setup()
      try {
        const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
        const now = Date.now()
        const old = now - 20 * 24 * 60 * 60_000
        await store.transaction(async (tx) => {
          const createdAt = new Date(old).toISOString()
          await tx.update(store.t.componentHistory).set({ createdAt })
          await tx.update(store.t.components).set({ createdAt, historyFrom: createdAt })
        })
        const check = { componentId: id, values: [[LATENCY, 25]] as const, statusSlugs: [] }
        queueCheck(check, old + 2 * 60 * 60_000)
        const keepDays = (days: number) => ({
          checksDays: days,
          statusesDays: days,
          changesDays: days,
          tiers: [{ stepMinutes: 60, keepDays: days + 1 }],
        })
        await changeRetention(store, keepDays(30))

        const [mesh] = await Promise.all([
          run((s) =>
            s.getMeshHistory({
              graph: 'default',
              startMs: null,
              endMs: null,
              tags: [],
              fields: [LATENCY],
            }),
          ),
          // Keeps less a little later each time.
          (async () => {
            for (let n = 0; n < i; n++) await Promise.resolve()
            await changeRetention(store, keepDays(7))
          })(),
        ])
        const past = mesh.components[0]
        expect(past?.series[LATENCY] !== undefined).toBe(mesh.startMs === old)
      } finally {
        await cleanup()
      }
    }
  })

  it('never answers with an empty history for a node that is being deleted', async () => {
    const { run, runExit } = await setup()
    for (const read of [
      (s: BlastMeshServiceShape, id: string) =>
        Effect.map(s.getNodeHistory({ componentId: id, startMs: null, endMs: null }), (h) => h.entries),
      (s: BlastMeshServiceShape, id: string) => s.listComponentHistory(id),
      (s: BlastMeshServiceShape) => s.listNodeHistoryBySlug('web'),
    ]) {
      const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
      const [history] = await Promise.all([
        runExit((s) => read(s, id)),
        run((s) => s.deleteNode(admin, 'web')),
      ])
      if (Exit.isSuccess(history)) {
        expect(history.value.map((e) => e.kind)).toEqual(['created'])
      } else {
        expect(Cause.findErrorOption(history.cause)).toMatchObject({ value: { _tag: 'NotFoundError' } })
      }
    }
  })

  it('keeps at least one graph when two simultaneous deleteGraph calls target both remaining graphs', async () => {
    const { run, runExit } = await setup()
    const [defaultGraph] = await run((s) => s.listGraphs())
    const second = await run((s) =>
      s.createGraph(admin, { name: 'Second', slug: 'second', description: '' }),
    )

    const exits = await Promise.all([
      runExit((s) => s.deleteGraph(admin, defaultGraph!.id)),
      runExit((s) => s.deleteGraph(admin, second.id)),
    ])

    const successes = exits.filter(Exit.isSuccess)
    const validations = exits.filter((e) => {
      if (!Exit.isFailure(e)) return false
      const err = Cause.findErrorOption(e.cause)
      return err._tag === 'Some' && err.value._tag === 'ValidationError'
    })
    expect(successes).toHaveLength(1)
    expect(validations).toHaveLength(1)
    expect(await run((s) => s.listGraphs())).toHaveLength(1)
  })
})

describe('async flushChecks', () => {
  it('handles overlapping flushes, mid-flush arrivals, and retries after failure without losing checks', async () => {
    const testStore = await createTestStore({ runSeed: true })
    opened.push(testStore)
    const { store } = testStore
    const [comp] = await store.db.select().from(store.t.components).limit(1)
    const baseMs = Date.parse('2026-07-01T00:00:00.000Z')

    // 1. Failing flush keeps the batch queued.
    let failFirst = true
    const flakyStore: Store = {
      ...store,
      transaction: async (f) => {
        if (!failFirst) return store.transaction(f)
        failFirst = false
        return store.transaction(async (tx) => {
          await f(tx)
          throw new Error('transient disk error')
        })
      },
    }

    queueCheck(
      { componentId: comp!.id, values: [['probe.result.latency_ms', 11]], statusSlugs: ['probe.status.up'] },
      baseMs,
    )
    await expect(flushChecks(flakyStore)).rejects.toThrow('transient disk error')

    // 2. Overlapping flushes + check pushed while first flush is running.
    let releaseFirstFlush!: () => void
    let startedFirstFlush!: () => void
    const firstStarted = new Promise<void>((r) => {
      startedFirstFlush = r
    })
    const firstGate = new Promise<void>((r) => {
      releaseFirstFlush = r
    })
    let slowOnce = true
    const slowStore: Store = {
      ...store,
      transaction: (f) =>
        store.transaction(async (tx) => {
          const result = await f(tx)
          if (slowOnce) {
            slowOnce = false
            startedFirstFlush()
            await firstGate
          }
          return result
        }),
    }

    queueCheck(
      { componentId: comp!.id, values: [['probe.result.latency_ms', 22]], statusSlugs: ['probe.status.up'] },
      baseMs + 10_000,
    )
    const flush1 = flushChecks(slowStore)
    await firstStarted

    // Arrives after the first flush took its batch, alongside a second overlapping flush request.
    queueCheck(
      { componentId: comp!.id, values: [['probe.result.latency_ms', 33]], statusSlugs: ['probe.status.up'] },
      baseMs + 20_000,
    )
    const flush2 = flushChecks(slowStore)
    releaseFirstFlush()
    await Promise.all([flush1, flush2])

    const params = {
      componentId: comp!.id,
      startMs: baseMs - 1000,
      endMs: baseMs + 60_000,
      limit: 10,
    }
    expect(hasPendingChecks()).toBe(false)
    const rows = await store.transaction((tx) =>
      listChecksTx(tx, store.t, params, baseMs + 60_000),
    )
    expect(rows.map((r) => r.value)).toEqual([33, 22, 11])
  })

  it.each([
    ['maintenance', runMaintenanceTick],
    ['a change of the retention', (store: Store) => changeRetention(store, DEFAULT_RETENTION)],
  ])('averages every waiting check when a history read fails during %s', async (_, maintain) => {
    const now = Math.floor(Date.now() / 300_000) * 300_000
    let clock = now
    const { run, runExit, store } = await setup({ now: () => clock })
    const { id } = await run((s) => s.createNodeForApi(admin, { ...NODE, slug: 'web' }))
    const check = (value: number) =>
      ({ componentId: id, values: [[LATENCY, value]], statusSlugs: [] }) as const
    for (let i = 1; i <= 10; i++) {
      // Another period each time, because a period is averaged only once.
      const end = now + i * 300_000
      // Maintenance averages up to clock - 2 min, so advance 2 min past the period end.
      clock = end + 120_000
      queueCheck(check(10), end - 90_000)
      await flushChecks(store)
      queueCheck(check(20), end - 30_000)
      const [missing] = await Promise.all([
        runExit((s) => s.getNodeHistory({ componentId: 'deleted', startMs: null, endMs: null })),
        // A little later each time.
        (async () => {
          for (let n = 0; n < i * 2; n++) await Promise.resolve()
          await maintain(store)
        })(),
      ])
      expect(Exit.isFailure(missing)).toBe(true)
      const averages = await store.db.select().from(store.t.checkAverages)
      expect(averages.find((a) => a.step === 300 && a.t === end / 1000 - 300)).toMatchObject({
        n: 2,
        sum: 30,
      })
    }
  })
})
