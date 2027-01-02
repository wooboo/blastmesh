import { sql } from 'drizzle-orm'
import { Cause, Effect, Exit, Layer } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, testDialect, type TestStore } from '@/db/test-store'
import { parseAndValidateGraphJson } from '@/domain/graph-json'
import {
  resetLegacyDependencyTypeWarning,
  resolveDependencyImpactInput,
} from '@/domain/impact'
import type { SessionUser } from '@/domain/schema'
import { buildCanonicalOidcCallbackUrl } from './auth'
import { resolveRoleFromGroups } from './rbac'
import { BlastMeshRepo, makeRepo } from './repo'
import { BlastMeshService, BlastMeshServiceLive } from './service'

const adminUser: SessionUser = {
  sub: 'u-admin',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  groups: ['blastmesh-admins'],
  authMode: 'oidc',
}

const paymentsOwner: SessionUser = {
  sub: 'u-owner',
  name: 'Payments Owner',
  email: 'owner@example.com',
  role: 'component_owner',
  groups: ['blastmesh-owners', 'team-payments'],
  authMode: 'oidc',
}

const viewerUser: SessionUser = {
  sub: 'u-viewer',
  name: 'Viewer',
  email: 'viewer@example.com',
  role: 'user',
  groups: ['team-retail'],
  authMode: 'oidc',
}

const opened: Array<TestStore> = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.cleanup()
})

async function makeTestLayer() {
  const testStore = await createTestStore({ runSeed: false })
  opened.push(testStore)
  const repoLayer = Layer.succeed(BlastMeshRepo, makeRepo(testStore.store))
  return BlastMeshServiceLive.pipe(Layer.provide(repoLayer))
}

describe('OIDC role mapping & BlastMeshService', () => {
  it('preserves HTTPS redirect_uri scheme for OIDC callbacks behind reverse proxies', () => {
    const canonical = buildCanonicalOidcCallbackUrl(
      new URL('http://internal-host:3000/api/auth/callback?code=abc123&state=xyz'),
      'https://blastmesh.example.com/api/auth/callback',
    )
    expect(canonical.href).toBe(
      'https://blastmesh.example.com/api/auth/callback?code=abc123&state=xyz',
    )
  })

  it('maps OIDC groups into admin, component_owner, and user roles', () => {
    const cfg = {
      adminGroup: 'blastmesh-admins',
      ownerGroup: 'blastmesh-owners',
    }
    expect(resolveRoleFromGroups(['blastmesh-admins'], cfg)).toBe('admin')
    expect(resolveRoleFromGroups(['blastmesh-owners'], cfg)).toBe(
      'component_owner',
    )
    expect(resolveRoleFromGroups(['everyone'], cfg)).toBe('user')
  })

  it('enforces RBAC on component creation, events, and subscriptions', async () => {
    const layer = await makeTestLayer()

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService

        // Viewer cannot create a component
        const deniedCreate = yield* Effect.exit(
          svc.createComponent(viewerUser, {
            name: 'Blocked',
            slug: 'blocked',
            team: 'Retail',
            ownerGroup: 'team-retail',
            description: 'Should fail',
            tier: 1,
            tagIds: [],
            customFields: {},
          }),
        )
        expect(Exit.isFailure(deniedCreate)).toBe(true)

        // Admin defines separate node & dependency tags and custom fields
        const coreNodeTag = yield* svc.createTag(adminUser, {
          scope: 'node',
          name: 'Tier-0 Core',
          slug: 'tier-0-core',
          description: 'Core system',
          color: '#2563eb',
          lineWidth: 4,
          lineStyle: 'double',
          animationType: null,
          computedRule: null,
        })
        const bizDepTag = yield* svc.createTag(adminUser, {
          scope: 'dependency',
          name: 'Business',
          slug: 'business',
          description: 'Business SLA',
          color: '#16a34a',
          lineWidth: null,
          lineStyle: null,
          animationType: 'flow',
          computedRule: null,
        })
        yield* svc.createCustomField(adminUser, {
          scope: 'node',
          key: 'sla_tier',
          label: 'SLA Target',
          fieldType: 'select',
          options: ['99.99%', '99.9%'],
          showOnGraph: true,
          computedRule: null,
        })

        // Admin creates two components and links them
        const ledger = yield* svc.createComponent(adminUser, {
          name: 'Core Ledger',
          slug: 'core-ledger',
          team: 'Core Banking',
          ownerGroup: 'team-core',
          description: 'Ledger',
          tier: 0,
          tagIds: [coreNodeTag.id],
          customFields: { sla_tier: '99.99%' },
        })
        const payments = yield* svc.createComponent(adminUser, {
          name: 'Payments',
          slug: 'payments',
          team: 'Payments',
          ownerGroup: 'team-payments',
          description: 'Payments engine',
          tier: 1,
          tagIds: [],
          customFields: {},
        })
        const dep1 = yield* svc.createDependency(adminUser, {
          sourceId: ledger.id,
          targetId: payments.id,
          impact: 'partial',
          impactDescription: 'Degrades payments',
          tagIds: [bizDepTag.id],
          customFields: { protocol: 'gRPC' },
        })
        expect(dep1.tagIds).toEqual([bizDepTag.id])
        expect(dep1.customFields).toEqual({ protocol: 'gRPC' })

        // Cross-scope tag assignment must fail validation
        const wrongScope = yield* Effect.exit(
          svc.setComponentTags(adminUser, {
            componentId: ledger.id,
            tagIds: [bizDepTag.id],
          }),
        )
        expect(Exit.isFailure(wrongScope)).toBe(true)

        yield* svc.createDependency(adminUser, {
          sourceId: ledger.id,
          targetId: payments.id,
          impact: 'hard',
          impactDescription: 'Halts settlement cutoff',
          tagIds: [bizDepTag.id],
          customFields: {},
        })
        yield* svc.createDependency(adminUser, {
          sourceId: payments.id,
          targetId: ledger.id,
          impact: 'performance',
          impactDescription: 'Reconciliation feed lags',
          tagIds: [],
          customFields: {},
        })

        // Payments owner cannot report an outage on Core Ledger (different ownerGroup)
        const wrongTeamEvent = yield* Effect.exit(
          svc.createEvent(paymentsOwner, {
            componentId: ledger.id,
            kind: 'outage',
            status: 'active',
            title: 'Unauthorized outage',
            description: '',
            startsAt: new Date().toISOString(),
            endsAt: null,
            externalSource: null,
            externalRef: null,
          }),
        )
        expect(Exit.isFailure(wrongTeamEvent)).toBe(true)

        // Payments owner CAN report an outage on Payments
        const ownEvent = yield* svc.createEvent(paymentsOwner, {
          componentId: payments.id,
          kind: 'outage',
          status: 'active',
          title: 'Payment queue stalled',
          description: 'Retry backlog',
          startsAt: new Date().toISOString(),
          endsAt: null,
          externalSource: null,
          externalRef: null,
        })
        expect(ownEvent.status).toBe('active')

        // Viewer CAN monitor Payments and immediately see it as impacted
        yield* svc.toggleSubscription(viewerUser, {
          componentId: payments.id,
          monitored: true,
          notifyPlanned: true,
          notifyUnplanned: true,
        })
        const snap = yield* svc.getMeshSnapshot(viewerUser)
        expect(snap.propagation.impactedMonitoredIds).toEqual([payments.id])

        // Resolve the event and confirm impact clears
        yield* svc.updateEventStatus(paymentsOwner, {
          eventId: ownEvent.id,
          status: 'resolved',
        })
        const afterResolve = yield* svc.getMeshSnapshot(viewerUser)
        expect(afterResolve.propagation.impactedMonitoredIds).toEqual([])

        return afterResolve
      }).pipe(Effect.provide(layer)),
    )

    expect(result.components).toHaveLength(2)
  })

  it('exports graph JSON, applies edits on import, preserves subscriptions, and rejects invalid JSON atomically', async () => {
    const layer = await makeTestLayer()

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService

        const nodeTag = yield* svc.createTag(adminUser, {
          scope: 'node',
          name: 'PCI Scope',
          slug: 'pci-scope',
          description: 'PCI',
          color: '#e11d48',
          lineWidth: 2,
          lineStyle: 'solid',
          animationType: null,
          computedRule: null,
        })
        const depTag = yield* svc.createTag(adminUser, {
          scope: 'dependency',
          name: 'Technical',
          slug: 'technical',
          description: 'Runtime API',
          color: '#2563eb',
          lineWidth: 2,
          lineStyle: 'solid',
          animationType: 'flow',
          computedRule: null,
        })
        yield* svc.createCustomField(adminUser, {
          scope: 'node',
          key: 'region',
          label: 'Region',
          fieldType: 'text',
          options: [],
          showOnGraph: true,
          computedRule: null,
        })

        const a = yield* svc.createComponent(adminUser, {
          name: 'Auth Service',
          slug: 'auth-service',
          team: 'Identity',
          ownerGroup: 'team-identity',
          description: 'Auth',
          tier: 0,
          tagIds: [nodeTag.id],
          customFields: { region: 'eu-west-1' },
        })
        const b = yield* svc.createComponent(adminUser, {
          name: 'Mobile App',
          slug: 'mobile-app',
          team: 'Mobile',
          ownerGroup: 'team-mobile',
          description: 'App',
          tier: 2,
          tagIds: [],
          customFields: {},
        })
        yield* svc.createDependency(adminUser, {
          sourceId: a.id,
          targetId: b.id,
          impact: 'hard',
          impactDescription: 'Login unavailable',
          tagIds: [depTag.id],
          customFields: { protocol: 'HTTPS' },
        })
        yield* svc.createEvent(adminUser, {
          componentId: a.id,
          kind: 'outage',
          status: 'active',
          title: 'Token signing error',
          description: 'HSM timeout',
          startsAt: new Date().toISOString(),
          endsAt: null,
          externalSource: null,
          externalRef: null,
        })
        yield* svc.toggleSubscription(viewerUser, {
          componentId: b.id,
          monitored: true,
          notifyPlanned: true,
          notifyUnplanned: true,
        })

        // 1. Export portable JSON
        const exported = yield* svc.exportGraph()
        expect(exported.version).toBe(1)
        expect(exported.components).toHaveLength(2)
        expect(exported.dependencies).toHaveLength(1)
        expect(exported.dependencies[0]?.source).toBe('auth-service')
        expect(exported.dependencies[0]?.target).toBe('mobile-app')
        expect(exported.events).toHaveLength(1)

        // 2. Viewer cannot import
        const deniedImport = yield* Effect.exit(
          svc.importGraph(viewerUser, { json: JSON.stringify(exported) }),
        )
        expect(Exit.isFailure(deniedImport)).toBe(true)

        // 3. Invalid JSON referencing unknown slug fails atomically without altering DB
        const broken = {
          ...exported,
          dependencies: [
            ...exported.dependencies,
            {
              source: 'does-not-exist',
              target: 'mobile-app',
              type: 'hard',
              impactDescription: 'Broken link',
              tags: [],
              customFields: {},
            },
          ],
        }
        const failedImport = yield* Effect.exit(
          svc.importGraph(adminUser, { json: JSON.stringify(broken) }),
        )
        expect(Exit.isFailure(failedImport)).toBe(true)
        const intact = yield* svc.getMeshSnapshot(viewerUser)
        expect(intact.components).toHaveLength(2)
        expect(intact.dependencies).toHaveLength(1)

        // 4. Modify exported JSON (add new node + link + tweak tag color) and import
        const modified = {
          ...exported,
          tags: exported.tags.map((t) =>
            t.slug === 'technical' ? { ...t, color: '#16a34a' } : t,
          ),
          components: [
            ...exported.components,
            {
              slug: 'web-portal',
              name: 'Web Portal',
              team: 'Web',
              ownerGroup: null,
              description: 'Customer web app',
              tier: 2,
              tags: [],
              customFields: { region: 'eu-central-1' },
            },
          ],
          dependencies: [
            ...exported.dependencies,
            {
              source: 'auth-service',
              target: 'web-portal',
              type: 'degraded',
              impactDescription: 'Web login degraded',
              tags: ['technical'],
              customFields: {},
            },
          ],
        }

        const summary = yield* svc.importGraph(adminUser, {
          json: JSON.stringify(modified),
        })
        expect(summary.components).toBe(3)
        expect(summary.dependencies).toBe(2)
        expect(summary.events).toBe(1)
        expect(summary.preservedSubscriptions).toBe(1)

        // Verify updated graph & preserved subscription + impact propagation
        const updated = yield* svc.getMeshSnapshot(viewerUser)
        expect(updated.components.map((c) => c.slug).sort()).toEqual([
          'auth-service',
          'mobile-app',
          'web-portal',
        ])
        expect(
          updated.tags.find((t) => t.slug === 'technical')?.color,
        ).toBe('#16a34a')
        expect(updated.subscriptions).toHaveLength(1)
        expect(updated.propagation.impactedMonitoredIds).toHaveLength(1)

        // 5. Importing topology without "events" preserves existing events
        const withoutEvents = { ...modified, events: null }
        const summary2 = yield* svc.importGraph(adminUser, {
          json: JSON.stringify(withoutEvents),
        })
        expect(summary2.events).toBe(1)
      }).pipe(Effect.provide(layer)),
    )
  })

  it('updates node probe status tags and metrics via API without clobbering unrelated tags or fields', async () => {
    const layer = await makeTestLayer()

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService

        const coreTag = yield* svc.createTag(adminUser, {
          scope: 'node',
          name: 'Core',
          slug: 'core',
          description: 'Core system',
          color: '#2563eb',
          lineWidth: 2,
          lineStyle: 'solid',
          animationType: null,
          computedRule: null,
        })

        yield* svc.createComponent(adminUser, {
          name: 'Identity API',
          slug: 'identity-api',
          team: 'Identity',
          ownerGroup: 'team-identity',
          description: 'Auth',
          tier: 0,
          tagIds: [coreTag.id],
          customFields: { endpoint: 'https://id.example.test/healthz' },
        })

        // Viewer cannot push probe status
        const denied = yield* Effect.exit(
          svc.applyNodeProbeStatus(viewerUser, {
            slug: 'identity-api',
            statusTag: 'probe-up',
            managedTags: ['probe-up', 'probe-down'],
            autoCreateTag: null,
            customFields: null,
          }),
        )
        expect(Exit.isFailure(denied)).toBe(true)

        // Probe auto-creates probe-up and attaches it while keeping "core" and "endpoint"
        const upRes = yield* svc.applyNodeProbeStatus(adminUser, {
          slug: 'identity-api',
          statusTag: 'probe-up',
          managedTags: ['probe-up', 'probe-degraded', 'probe-down'],
          autoCreateTag: {
            name: 'Probe Up',
            description: 'Healthy endpoint',
            color: '#16a34a',
            lineWidth: null,
            lineStyle: null,
          },
          customFields: {
            probe_latency_ms: 38,
            probe_http_status: 200,
          },
        })
        expect(upRes.tagChanged).toBe(true)
        expect(upRes.tags).toEqual(['core', 'probe-up'])
        expect(upRes.customFields).toEqual({
          endpoint: 'https://id.example.test/healthz',
          probe_latency_ms: 38,
          probe_http_status: 200,
        })

        // Repeating the same status reports tagChanged = false
        const repeatRes = yield* svc.applyNodeProbeStatus(adminUser, {
          slug: 'identity-api',
          statusTag: 'probe-up',
          managedTags: ['probe-up', 'probe-degraded', 'probe-down'],
          autoCreateTag: null,
          customFields: { probe_latency_ms: 41 },
        })
        expect(repeatRes.tagChanged).toBe(false)

        // Transitioning to probe-down replaces probe-up but keeps "core"
        const downRes = yield* svc.applyNodeProbeStatus(adminUser, {
          slug: 'identity-api',
          statusTag: 'probe-down',
          managedTags: ['probe-up', 'probe-degraded', 'probe-down'],
          autoCreateTag: {
            name: 'Probe Down',
            description: 'Endpoint failed',
            color: '#ef4444',
            lineWidth: 4,
            lineStyle: 'solid',
          },
          customFields: {
            probe_latency_ms: 5002,
            probe_http_status: null,
            probe_error: 'Timeout',
          },
        })
        expect(downRes.tagChanged).toBe(true)
        expect(downRes.tags).toEqual(['core', 'probe-down'])
        expect(downRes.customFields).toEqual({
          endpoint: 'https://id.example.test/healthz',
          probe_latency_ms: 5002,
          probe_error: 'Timeout',
        })

        const nodes = yield* svc.listNodesForApi()
        expect(nodes).toHaveLength(1)
        expect(nodes[0]?.tags).toEqual(['core', 'probe-down'])
        expect(nodes[0]?.customFields.endpoint).toBe(
          'https://id.example.test/healthz',
        )

        // Verify node history recorded creation, probe-up, and probe-down transitions
        // while skipping the unchanged repeat probe-up tick
        const history = yield* svc.listNodeHistoryBySlug('identity-api', 50)
        expect(history.length).toBeGreaterThanOrEqual(3)
        expect(history[0]?.kind).toBe('probe')
        expect(history[0]?.tagsAdded).toEqual(['probe-down'])
        expect(history[0]?.tagsRemoved).toEqual(['probe-up'])
        expect(
          history[0]?.fieldChanges.some(
            (c) => c.key === 'probe_error' && c.after === 'Timeout',
          ),
        ).toBe(true)
      }).pipe(Effect.provide(layer)),
    )
  })

  it('validates statusTag format before checking whether the node exists', async () => {
    const layer = await makeTestLayer()
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.applyNodeProbeStatus(adminUser, {
          slug: 'does-not-exist',
          statusTag: 'INVALID TAG!',
          managedTags: [],
          autoCreateTag: null,
          customFields: null,
        })
      }).pipe(Effect.provide(layer)),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const err = Cause.findErrorOption(exit.cause)
      expect(err._tag).toBe('Some')
      if (err._tag === 'Some') {
        expect(err.value._tag).toBe('ValidationError')
      }
    }
  })

  it('returns components by slug and edges as they were added, also after updates and imports', async () => {
    const layer = await makeTestLayer()
    if (testDialect() === 'postgresql') {
      // So few rows would come from an index, in order by chance. Large tables are read as they lie.
      const { store } = opened[0]!
      const useIndexes = (value: string) =>
        store.db
          .select({
            index: sql`set_config('enable_indexscan', ${value}, false)`,
            bitmap: sql`set_config('enable_bitmapscan', ${value}, false)`,
          })
          .from(sql`(values (1)) as _one`)
      await useIndexes('off')
      const { cleanup } = opened[0]!
      opened[0] = { store, cleanup: () => useIndexes('on').then(cleanup) }
    }
    const edges = ['c>a', 'a>b', 'c>b', 'b>a', 'a>c', 'b>c']
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        for (const slug of ['c', 'a', 'b']) {
          yield* svc.createNodeForApi(adminUser, {
            slug,
            name: slug,
            team: 'Platform',
            description: '',
            tier: 1,
            tags: [],
            customFields: {},
          })
        }
        for (const edge of edges) {
          const [source, target] = edge.split('>') as [string, string]
          yield* svc.createEdgeForApi(adminUser, {
            source,
            target,
            impact: 'hard',
            impactDescription: '',
            tags: [],
          })
        }
        const order = Effect.map(svc.getMeshSnapshot(adminUser), (mesh) => {
          const slugs = new Map(mesh.components.map((c) => [c.id, c.slug]))
          return {
            components: [...slugs.values()],
            edges: mesh.dependencies.map((d) => `${slugs.get(d.sourceId)}>${slugs.get(d.targetId)}`),
          }
        })
        const expected = { components: ['a', 'b', 'c'], edges }
        expect(yield* order).toEqual(expected)

        const { dependencies } = yield* svc.getMeshSnapshot(adminUser)
        yield* svc.patchNodeMeta(adminUser, {
          slug: 'a',
          tags: null,
          addTags: [],
          removeTags: [],
          customFields: { note: 'x' },
        })
        yield* svc.updateDependency(adminUser, {
          id: dependencies[0]!.id,
          impact: 'hard',
          impactDescription: 'changed',
        })
        expect(yield* order).toEqual(expected)

        const graph = yield* svc.exportGraph({ includeEvents: false })
        for (let i = 0; i < 2; i++) {
          yield* svc.importGraph(adminUser, { json: JSON.stringify(graph) })
          expect((yield* order).edges).toEqual(
            graph.dependencies.map((d) => `${d.source}>${d.target}`),
          )
        }
      }).pipe(Effect.provide(layer)),
    )
  })

  it('accepts a tier with a fraction', async () => {
    const layer = await makeTestLayer()
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        yield* svc.createNodeForApi(adminUser, {
          slug: 'half',
          name: 'Half',
          team: 'Platform',
          description: '',
          tier: 1.5,
          tags: [],
          customFields: {},
        })
        const mesh = yield* svc.getMeshSnapshot(adminUser)
        expect(mesh.components[0]?.tier).toBe(1.5)
      }).pipe(Effect.provide(layer)),
    )
  })

  it('merges custom field patches for components and dependencies without clobbering concurrent writes', async () => {
    const layer = await makeTestLayer()
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService

        const api = yield* svc.createComponent(adminUser, {
          name: 'API',
          slug: 'api',
          team: 'Platform',
          ownerGroup: null,
          description: '',
          tier: 1,
          tagIds: [],
          customFields: {
            region: 'eu-west-1',
            adhoc_note: 'initial',
            removable: 'bye',
          },
        })
        const db = yield* svc.createComponent(adminUser, {
          name: 'DB',
          slug: 'db',
          team: 'Platform',
          ownerGroup: null,
          description: '',
          tier: 0,
          tagIds: [],
          customFields: {},
        })
        const dep = yield* svc.createDependency(adminUser, {
          sourceId: db.id,
          targetId: api.id,
          impact: 'hard',
          impactDescription: 'DB outage stops API',
          tagIds: [],
          customFields: {
            protocol: 'postgres',
            adhoc_dep: 'v1',
            stale_flag: true,
          },
        })

        // Simulate a probe / API write arriving between UI load and UI save
        yield* svc.patchNodeMeta(adminUser, {
          slug: 'api',
          tags: null,
          addTags: null,
          removeTags: null,
          customFields: {
            'probe.result.latency_ms': 37,
            region: 'eu-central-1',
          },
        })
        yield* svc.patchEdgeMeta(adminUser, {
          id: dep.id,
          tags: null,
          addTags: null,
          removeTags: null,
          customFields: { 'net.rtt_ms': 4 },
        })

        // UI saves only the keys the user touched or removed (including an undefined key)
        const updatedCompFields = yield* svc.setComponentCustomFields(
          adminUser,
          {
            componentId: api.id,
            customFields: {
              adhoc_note: 'edited',
              removable: null,
              added_key: 42,
            },
          },
        )
        expect(updatedCompFields).toEqual({
          region: 'eu-central-1',
          'probe.result.latency_ms': 37,
          adhoc_note: 'edited',
          added_key: 42,
        })

        const updatedDepFields = yield* svc.setDependencyCustomFields(
          adminUser,
          {
            dependencyId: dep.id,
            customFields: {
              protocol: null,
              adhoc_dep: 'v2',
              stale_flag: null,
              'net.port': 5432,
            },
          },
        )
        expect(updatedDepFields).toEqual({
          'net.rtt_ms': 4,
          adhoc_dep: 'v2',
          'net.port': 5432,
        })
      }).pipe(Effect.provide(layer)),
    )
  })

  it('creates edges via API with optional customFields and validates field keys', async () => {
    const layer = await makeTestLayer()
    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        for (const slug of ['src', 'dst-a', 'dst-b', 'dst-c']) {
          yield* svc.createNodeForApi(adminUser, {
            slug,
            name: slug,
            team: 'Platform',
            description: '',
            tier: 1,
            tags: [],
            customFields: {},
          })
        }

        // Without customFields (backwards-compatible)
        const withoutFields = yield* svc.createEdgeForApi(adminUser, {
          source: 'src',
          target: 'dst-a',
          impact: 'hard',
          impactDescription: 'Required',
          tags: [],
        })
        expect(withoutFields.customFields).toEqual({})
        expect(withoutFields.impact).toBe('hard')
        expect(withoutFields.type).toBe('hard')

        // With customFields
        const withFields = yield* svc.createEdgeForApi(adminUser, {
          source: 'src',
          target: 'dst-b',
          impact: 'partial',
          impactDescription: 'Slower responses',
          tags: [],
          customFields: {
            protocol: 'gRPC',
            'net.port': 443,
            tls: true,
          },
        })
        expect(withFields.impact).toBe('partial')
        expect(withFields.type).toBe('degraded')
        expect(withFields.customFields).toEqual({
          protocol: 'gRPC',
          'net.port': 443,
          tls: true,
        })

        // Invalid customField key fails with ValidationError
        const badKeyExit = yield* Effect.exit(
          svc.createEdgeForApi(adminUser, {
            source: 'src',
            target: 'dst-c',
            impact: 'performance',
            impactDescription: '',
            tags: [],
            customFields: { 'Bad-Key!': 'nope' },
          }),
        )
        expect(Exit.isFailure(badKeyExit)).toBe(true)
        if (Exit.isFailure(badKeyExit)) {
          const err = Cause.findErrorOption(badKeyExit.cause)
          expect(err._tag).toBe('Some')
          if (err._tag === 'Some') {
            expect(err.value._tag).toBe('ValidationError')
          }
        }
      }).pipe(Effect.provide(layer)),
    )
  })

  it('round-trips dependency impacts with 0.3.0 database rows on SQLite and PostgreSQL', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const { store } = testStore
    const layer = BlastMeshServiceLive.pipe(
      Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(store))),
    )
    const now = new Date().toISOString()

    // Insert components and 0.3.0-format dependency rows directly in the database
    await store.transaction(async (tx) => {
      for (const slug of ['src', 't-hard', 't-partial', 't-perf', 't-soft']) {
        await tx.insert(store.t.components).values({
          id: `cmp-${slug}`,
          slug,
          name: slug,
          team: 'Core',
          ownerGroup: null,
          description: '',
          tier: 1,
          customFieldsJson: '{}',
          createdAt: now,
          updatedAt: now,
        })
        await tx.insert(store.t.componentGraphs).values({
          componentId: `cmp-${slug}`,
          graphId: 'graph-default',
          createdAt: now,
        })
      }
      await tx.insert(store.t.dependencies).values([
        { id: 'dep-030-hard', sourceId: 'cmp-src', targetId: 'cmp-t-hard', type: 'hard', impactDescription: '', customFieldsJson: '{}', createdAt: now },
        { id: 'dep-030-deg', sourceId: 'cmp-src', targetId: 'cmp-t-partial', type: 'degraded', impactDescription: '', customFieldsJson: '{}', createdAt: now },
        { id: 'dep-030-async', sourceId: 'cmp-src', targetId: 'cmp-t-perf', type: 'async', impactDescription: '', customFieldsJson: '{}', createdAt: now },
        { id: 'dep-030-dep', sourceId: 'cmp-src', targetId: 'cmp-t-soft', type: 'deployment', impactDescription: '', customFieldsJson: '{}', createdAt: now },
      ])
    })

    await Effect.runPromise(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        const snap = yield* svc.getMeshSnapshot(adminUser)
        expect(
          snap.dependencies.map((d) => [d.id, d.impact]),
        ).toEqual([
          ['dep-030-hard', 'hard'],
          ['dep-030-deg', 'partial'],
          ['dep-030-async', 'performance'],
          ['dep-030-dep', 'soft'],
        ])

        // API and export emit both impact and deprecated type
        const apiEdges = yield* svc.listEdgesForApi()
        expect(apiEdges.map((e) => [e.target, e.impact, e.type])).toEqual([
          ['t-hard', 'hard', 'hard'],
          ['t-partial', 'partial', 'degraded'],
          ['t-perf', 'performance', 'async'],
          ['t-soft', 'soft', 'deployment'],
        ])

        // Create a new soft dependency and verify the DB stores the 0.3.0 column value
        const created = yield* svc.createDependency(adminUser, {
          sourceId: 'cmp-t-hard',
          targetId: 'cmp-t-soft',
          impact: 'soft',
          impactDescription: 'Link only',
          tagIds: [],
          customFields: {},
        })
        expect(created.impact).toBe('soft')

        // Patch impact via patchEdgeMeta (with RBAC check)
        const deniedPatch = yield* Effect.exit(
          svc.patchEdgeMeta(viewerUser, {
            id: created.id,
            impact: 'performance',
            tags: null,
            addTags: null,
            removeTags: null,
            customFields: null,
          }),
        )
        expect(Exit.isFailure(deniedPatch)).toBe(true)

        const patched = yield* svc.patchEdgeMeta(adminUser, {
          id: created.id,
          impact: 'performance',
          tags: null,
          addTags: null,
          removeTags: null,
          customFields: null,
        })
        expect(patched.impact).toBe('performance')
        expect(patched.type).toBe('async')
      }).pipe(Effect.provide(layer)),
    )

    // Verify raw stored column value stays compatible with 0.3.0
    const rawRows = await store.db.select().from(store.t.dependencies)
    const patchedRow = rawRows.find(
      (r) => r.sourceId === 'cmp-t-hard' && r.targetId === 'cmp-t-soft',
    )
    expect(patchedRow?.type).toBe('async')
  })

  it('handles impact and deprecated type inputs for REST and graph JSON import', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    resetLegacyDependencyTypeWarning()
    try {
      // REST input resolution: new impact, old type (warns once), both (impact wins), neither (error), unknown (error)
      expect(
        resolveDependencyImpactInput({ impact: 'soft' }, { context: 'POST /api/v1/edges' }),
      ).toEqual({ ok: true, impact: 'soft' })
      expect(warnSpy).not.toHaveBeenCalled()

      expect(
        resolveDependencyImpactInput({ type: 'deployment' }, { context: 'POST /api/v1/edges' }),
      ).toEqual({ ok: true, impact: 'soft' })
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // Second legacy usage does not log again in the same process
      expect(
        resolveDependencyImpactInput({ type: 'async' }, { context: 'POST /api/v1/edges' }),
      ).toEqual({ ok: true, impact: 'performance' })
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // Both given: impact wins
      expect(
        resolveDependencyImpactInput(
          { impact: 'hard', type: 'deployment' },
          { context: 'POST /api/v1/edges' },
        ),
      ).toEqual({ ok: true, impact: 'hard' })

      // Neither given in REST: error naming allowed values
      const missing = resolveDependencyImpactInput({}, { context: 'POST /api/v1/edges' })
      expect(missing.ok).toBe(false)
      if (!missing.ok) {
        expect(missing.error).toContain('hard, partial, performance, soft')
      }

      // Unknown value in REST: error naming allowed values
      const unknownImpact = resolveDependencyImpactInput(
        { impact: 'bogus' },
        { context: 'POST /api/v1/edges' },
      )
      expect(unknownImpact.ok).toBe(false)
      if (!unknownImpact.ok) {
        expect(unknownImpact.error).toContain('hard, partial, performance, soft')
      }
      const unknownType = resolveDependencyImpactInput(
        { type: 'bogus' },
        { context: 'POST /api/v1/edges' },
      )
      expect(unknownType.ok).toBe(false)
      if (!unknownType.ok) {
        expect(unknownType.error).toContain('hard, partial, performance, soft')
      }

      // Graph JSON import: old type, new impact, both (impact wins), neither (defaults to partial), unknown (rejected)
      const base = {
        version: 1,
        tags: [],
        customFields: [],
        components: [
          { slug: 'a', name: 'A', team: 'T' },
          { slug: 'b', name: 'B', team: 'T' },
        ],
      }
      const parsed = parseAndValidateGraphJson(
        JSON.stringify({
          ...base,
          dependencies: [
            { source: 'a', target: 'b', type: 'deployment' },
            { source: 'a', target: 'b', impact: 'performance' },
            { source: 'a', target: 'b', impact: 'hard', type: 'async' },
            { source: 'a', target: 'b' },
          ],
        }),
      )
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.graph.dependencies.map((d) => [d.impact, d.type])).toEqual([
          ['soft', 'deployment'],
          ['performance', 'async'],
          ['hard', 'hard'],
          ['partial', 'degraded'],
        ])
      }

      const invalidImport = parseAndValidateGraphJson(
        JSON.stringify({
          ...base,
          dependencies: [{ source: 'a', target: 'b', impact: 'mystery' }],
        }),
      )
      expect(invalidImport.ok).toBe(false)
      if (!invalidImport.ok) {
        expect(invalidImport.errors[0]).toContain('hard, partial, performance, soft')
      }
    } finally {
      warnSpy.mockRestore()
      resetLegacyDependencyTypeWarning()
    }
  })
})
