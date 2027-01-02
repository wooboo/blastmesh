import { Effect, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore, type TestStore } from '@/db/test-store'
import { evaluateAlerts, type AlertState, type IncidentState } from '@/domain/alerts'
import type { DomainError } from '@/domain/errors'
import type { SessionUser } from '@/domain/schema'
import { BlastMeshRepo, makeRepo } from './repo'
import { BlastMeshService, BlastMeshServiceLive, type BlastMeshServiceShape } from './service'

const admin: SessionUser = {
  sub: 'u-admin',
  name: 'Admin',
  email: null,
  role: 'admin',
  groups: [],
  authMode: 'oidc',
}
const viewer: SessionUser = { ...admin, sub: 'u-viewer', role: 'user' }

const NODE = { team: 'Infra', description: '', tier: 1, tags: [], customFields: {} }
const EDGE = { impact: 'hard' as const, impactDescription: '', tags: [] }
let testStore: TestStore
let layer: Layer.Layer<BlastMeshService>

const exit = <A>(f: (s: BlastMeshServiceShape) => Effect.Effect<A, DomainError>) =>
  Effect.runPromise(Effect.exit(Effect.flatMap(BlastMeshService, f)).pipe(Effect.provide(layer)))
const run = <A>(f: (s: BlastMeshServiceShape) => Effect.Effect<A, DomainError>) =>
  Effect.runPromise(Effect.flatMap(BlastMeshService, f).pipe(Effect.provide(layer)))

const snapshot = (graph: string) => run((s) => s.getMeshSnapshot(admin, graph))
const slugs = async (graph: string) => (await snapshot(graph)).components.map((c) => c.slug)
const edges = async (graph: string) =>
  (await run((s) => s.listEdgesForApi(graph))).map((e) => `${e.source}>${e.target}`)
const node = (graph: string, slug: string) => run((s) => s.getNodeForApi(slug, graph))
const create = (graph: string, slug: string) =>
  run((s) => s.createNodeForApi(admin, { ...NODE, name: slug, slug, graphSlug: graph }))
const connect = (graph: string, source: string, target: string) =>
  run((s) => s.createEdgeForApi(admin, { ...EDGE, source, target, graphSlug: graph }))
const put = (slug: string, graph: string, shown = true) =>
  run((s) => s.setNodeOnGraph(admin, { slug, graphSlug: graph, shown }))
/** `<component>:<severity>` of what the graph shows as affected. */
const affected = async (graph: string) => {
  const { components, propagation } = await snapshot(graph)
  return components.flatMap((c) => {
    const { effectiveSeverity } = propagation.components[c.id]!
    return effectiveSeverity === 'operational' ? [] : [`${c.slug}:${effectiveSeverity}`]
  })
}
const reportOutage = async (slug: string) => {
  const { id } = await run((s) => s.getNodeForApi(slug))
  return run((s) =>
    s.createEvent(admin, {
      componentId: id,
      kind: 'outage',
      status: 'active',
      title: `${slug} is down`,
      description: '',
      startsAt: new Date().toISOString(),
      endsAt: null,
      externalSource: null,
      externalRef: null,
    }),
  )
}
const setStatus = (graph: string | undefined, slug: string, statusTag: string) =>
  run((s) =>
    s.applyNodeProbeStatus(admin, {
      slug,
      graphSlug: graph,
      statusTag,
      managedTags: ['probe.status.up', 'probe.status.down'],
      autoCreateTag: { name: statusTag, description: '', color: null, lineWidth: null, lineStyle: null },
      customFields: null,
    }),
  )
const graphId = async (slug: string) =>
  (await run((s) => s.listGraphs())).find((g) => g.slug === slug)!.id
const exportJson = async (graph: string) => run((s) => s.exportGraph({ graphSlug: graph }))
const importJson = async (graph: string, json: unknown) => {
  const id = await graphId(graph)
  return run((s) => s.importGraph(admin, { graphId: id, json: JSON.stringify(json) }))
}

// `host` is on both graphs; `db` only on the default one and `app` only in the shop.
beforeEach(async () => {
  testStore = await createTestStore({ runSeed: false })
  layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(testStore.store))),
  )
  for (const slug of ['shop', 'third']) {
    await run((s) => s.createGraph(admin, { name: slug, slug, description: '' }))
  }
  await create('default', 'host')
  await create('default', 'db')
  await connect('default', 'host', 'db')
  await create('shop', 'app')
  await put('host', 'shop')
  await connect('shop', 'host', 'app')
})
afterEach(() => testStore.cleanup())

describe('components and dependencies common to all graphs', () => {
  it('shows one component on two graphs, each with its own position', async () => {
    const host = await node('default', 'host')
    expect(await node('shop', 'host')).toEqual(host)
    expect(host.graphs).toEqual(['default', 'shop'])
    expect(await slugs('default')).toEqual(['db', 'host'])
    expect(await slugs('shop')).toEqual(['app', 'host'])
    expect(await slugs('third')).toEqual([])

    const shop = await graphId('shop')
    await run((s) =>
      s.saveComponentPositions(admin, {
        graphId: shop,
        positions: [{ componentId: host.id, x: 5, y: 7 }],
      }),
    )
    const position = async (graph: string) => {
      const { posX, posY } = (await snapshot(graph)).components.find((c) => c.id === host.id)!
      return [posX, posY]
    }
    expect(await position('shop')).toEqual([5, 7])
    expect(await position('default')).toEqual([null, null])
  })

  it('shows a dependency on every graph that has both of its ends', async () => {
    expect(await edges('default')).toEqual(['host>db'])
    expect(await edges('shop')).toEqual(['host>app'])
    await put('db', 'shop')
    expect(await edges('shop')).toEqual(['host>app', 'host>db'])

    const shop = await snapshot('shop')
    const edge = shop.dependencies.find((d) => d.targetId !== shop.dependencies[0]!.targetId)!
    await run((s) => s.deleteDependency(admin, edge.id))
    expect((await snapshot('default')).dependencies.length + 1).toBe(shop.dependencies.length)
  })

  it('keeps several dependencies of one type between two components', async () => {
    const first = (await snapshot('default')).mesh.dependencies[0]!
    const second = await run((s) =>
      s.createDependency(admin, {
        sourceId: first.sourceId,
        targetId: first.targetId,
        impact: first.impact,
        impactDescription: 'backup link',
        tagIds: [],
        customFields: {},
      }),
    )
    const shown = async () =>
      (await snapshot('default')).dependencies.map((d) => [d.id, d.impactDescription])
    expect(await shown()).toEqual([
      [first.id, ''],
      [second.id, 'backup link'],
    ])

    const file = await exportJson('default')
    await importJson('default', file)
    expect(await shown()).toEqual([
      [first.id, ''],
      [second.id, 'backup link'],
    ])
    // Another graph that takes the file over shows the same ones, not copies.
    await importJson('third', {
      ...file,
      dependencies: file.dependencies.map((d) => ({ ...d, impactDescription: 'edited' })),
    })
    expect(await shown()).toEqual([
      [first.id, 'edited'],
      [second.id, 'edited'],
    ])
    await importJson('default', file)
    await importJson('default', { ...file, dependencies: [file.dependencies[1]!] })
    expect(await shown()).toEqual([[second.id, 'backup link']])
  })

  it('shows an outage on every graph it reaches, also through components that are not there', async () => {
    // db > cache > app, and the shop has neither db nor cache.
    await create('third', 'cache')
    await run((s) => s.createEdgeForApi(admin, { ...EDGE, source: 'db', target: 'cache' }))
    await run((s) => s.createEdgeForApi(admin, { ...EDGE, source: 'cache', target: 'app' }))
    await reportOutage('db')

    expect(await affected('default')).toEqual(['db:outage'])
    expect(await affected('shop')).toEqual(['app:outage'])
    expect(await affected('third')).toEqual(['cache:outage'])
    const shop = await snapshot('shop')
    expect(shop.events.map((e) => e.title)).toEqual(['db is down'])
    expect(await edges('shop')).toEqual(['host>app'])
    expect((await exportJson('shop')).events).toEqual([])
  })

  it('leaves out events that do not touch the graph', async () => {
    await reportOutage('db')
    expect((await snapshot('shop')).events).toEqual([])
  })

  it('has every slug once', async () => {
    const taken = await exit((s) =>
      s.createNodeForApi(admin, { ...NODE, name: 'Host', slug: 'host', graphSlug: 'third' }),
    )
    expect(JSON.stringify(taken)).toContain('ConflictError')
  })

  it('needs rights, and never falls back to another graph or component', async () => {
    const host = (await node('default', 'host')).id
    const third = await graphId('third')
    for (const attempt of [
      exit((s) => s.addToGraph(viewer, { componentId: host, graphId: third })),
      exit((s) => s.removeFromGraph(viewer, { componentId: host, graphId: third })),
      exit((s) => s.deleteComponent(viewer, { id: host })),
      exit((s) => s.setNodeOnGraph(admin, { slug: 'host', graphSlug: 'typo', shown: true })),
      exit((s) => s.setNodeOnGraph(admin, { slug: 'db', graphSlug: 'shop', shown: false })),
      exit((s) => s.deleteNode(admin, 'host', 'typo')),
      exit((s) => s.deleteNode(admin, 'db', 'shop')),
      exit((s) => s.getNodeForApi('db', 'shop')),
      exit((s) => s.listNodesForApi('typo')),
      exit((s) => s.listEdgesForApi('typo')),
    ]) {
      expect((await attempt)._tag).toBe('Failure')
    }
    expect(await slugs('third')).toEqual([])
    expect(await slugs('default')).toEqual(['db', 'host'])
  })

  it('takes a component off a graph without deleting it or its dependencies', async () => {
    expect(await put('host', 'shop', false)).toEqual({ slug: 'host', graphs: ['default'] })
    expect(await slugs('shop')).toEqual(['app'])
    expect(await edges('shop')).toEqual([])
    await put('host', 'default', false)
    expect((await run((s) => s.listNodesForApi())).map((n) => [n.slug, n.graphs])).toEqual([
      ['app', ['shop']],
      ['db', ['default']],
      ['host', []],
    ])
    await put('host', 'shop')
    expect(await edges('shop')).toEqual(['host>app'])

    await run((s) => s.deleteNode(admin, 'host'))
    expect(await slugs('shop')).toEqual(['app'])
    expect(await run((s) => s.listEdgesForApi())).toEqual([])
  })

  it('keeps the components of a deleted graph, unless asked to delete those that are only there', async () => {
    const shop = await graphId('shop')
    const home = await graphId('default')
    await run((s) => s.deleteGraph(admin, { id: shop }))
    expect((await run((s) => s.getNodeForApi('app'))).graphs).toEqual([])
    await put('host', 'third')
    await run((s) => s.deleteGraph(admin, { id: home, deleteOwnComponents: true }))
    expect((await run((s) => s.listNodesForApi())).map((n) => n.slug)).toEqual(['app', 'host'])
  })

  it('survives an export and import of either graph', async () => {
    await setStatus('default', 'host', 'probe.status.down')
    const before = await Promise.all(['default', 'shop'].map(exportJson))
    const ids = (await run((s) => s.listNodesForApi())).map((n) => n.id)
    await importJson('default', before[0])
    await importJson('shop', before[1])
    const content = (files: typeof before) => files.map((f) => ({ ...f, exportedAt: '' }))
    expect(content(await Promise.all(['default', 'shop'].map(exportJson)))).toEqual(content(before))
    expect((await run((s) => s.listNodesForApi())).map((n) => n.id)).toEqual(ids)
  })

  it('imports existing components into another graph instead of copying them', async () => {
    const file = await exportJson('default')
    await importJson('third', { ...file, dependencies: [] })
    expect(await slugs('third')).toEqual(['db', 'host'])
    // The file did not know of the dependency, because the graph had not shown it.
    expect(await edges('third')).toEqual(['host>db'])
    expect(await run((s) => s.listNodesForApi())).toHaveLength(3)
  })

  it('deletes what an import leaves out, except what other graphs show', async () => {
    const file = await exportJson('default')
    await importJson('default', { ...file, components: [], dependencies: [] })
    expect(await slugs('default')).toEqual([])
    expect((await run((s) => s.listNodesForApi())).map((n) => n.slug)).toEqual(['app', 'host'])
    expect(await edges('shop')).toEqual(['host>app'])
  })

  it('alerts once, with everything that the outage takes down', async () => {
    for (const slug of ['host', 'db', 'app']) await setStatus(undefined, slug, 'probe.status.down')
    let states: ReadonlyArray<AlertState> = []
    let incidents: ReadonlyArray<IncidentState> = []
    const round = async (nowMs: number) => {
      const here = await snapshot('third')
      const evaluation = evaluateAlerts({
        mesh: { ...here, ...here.mesh },
        previous: states,
        incidents,
        nowMs,
      })
      states = evaluation.states
      incidents = evaluation.open.map((o) => o.state)
      return evaluation
    }
    const start = Date.now()
    await round(start)
    const { open } = await round(start + 300_000)
    expect(states).toHaveLength(3)
    expect(open).toHaveLength(1)
    expect(open[0]!.causes.map((c) => c.name)).toEqual(['host'])
    expect(open[0]!.causes[0]!.downWithIt.map((c) => c.name)).toEqual(['app', 'db'])
  })
})
