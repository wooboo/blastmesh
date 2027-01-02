import { Cause, Effect, Exit, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestStore, type TestStore } from '@/db/test-store'
import type { SessionUser } from '@/domain/schema'
import { canReportCheckin, resolveSessionFromHeaders } from './auth'
import { subscribeMeshEvents, type MeshRealtimeEvent } from './realtime'
import { BlastMeshRepo, makeRepo } from './repo'
import { BlastMeshService, BlastMeshServiceLive, type BlastMeshServiceShape } from './service'

const admin: SessionUser = {
  sub: 'admin',
  name: 'Admin',
  email: null,
  role: 'admin',
  groups: [],
  authMode: 'oidc',
}
const viewer: SessionUser = { ...admin, sub: 'viewer', role: 'user' }

const opened: Array<TestStore> = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.cleanup()
})

async function setup() {
  const testStore = await createTestStore({ runSeed: false })
  opened.push(testStore)
  const layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(testStore.store))),
  )
  const call = <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      return yield* fn(yield* BlastMeshService)
    }).pipe(Effect.provide(layer))
  return {
    run: <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(call(fn)),
    fails: async <A, E>(fn: (svc: BlastMeshServiceShape) => Effect.Effect<A, E>) =>
      Exit.isFailure(await Effect.runPromiseExit(call(fn))),
  }
}

const node = (slug: string, customFields: Record<string, string | number> = {}) => ({
  slug,
  name: slug,
  team: 'Jobs',
  description: '',
  tier: 1,
  tags: [],
  customFields,
})
const JOB = node('nightly', { 'checkin.max_age_minutes': 60 })

describe('check-ins', () => {
  it('records the result, the status tag and history', async () => {
    const { run } = await setup()
    await run((s) => s.createNodeForApi(admin, JOB))
    await run((s) => s.recordCheckin({ slug: 'nightly', status: 'ok', durationSeconds: 5 }))
    let job = await run((s) => s.getNodeForApi('nightly'))
    expect(job.tags).toEqual(['probe.status.up'])
    expect(job.customFields).toMatchObject({
      'checkin.last_status': 'ok',
      'checkin.duration_seconds': 5,
    })
    await run((s) => s.recordCheckin({ slug: 'nightly', status: 'fail', message: 'exit 1' }))
    job = await run((s) => s.getNodeForApi('nightly'))
    expect(job.tags).toEqual(['probe.status.down'])
    expect(job.customFields['checkin.message']).toBe('exit 1')
    expect(await run((s) => s.listComponentHistory(job.id))).not.toHaveLength(0)
  })

  it('marks a missing check-in as down once, and a new one brings it back', async () => {
    const { run } = await setup()
    await run((s) => s.createNodeForApi(admin, JOB))
    const later = Date.now() + 61 * 60_000
    expect(await run((s) => s.markOverdueCheckins(Date.now()))).toEqual([])
    expect(await run((s) => s.markOverdueCheckins(later))).toEqual(['nightly'])
    expect(await run((s) => s.markOverdueCheckins(later))).toEqual([])
    const job = await run((s) => s.getNodeForApi('nightly'))
    expect(job.tags).toEqual(['probe.status.down'])
    expect(job.customFields['checkin.message']).toBe('never checked in (expected within 1h)')
    await run((s) => s.recordCheckin({ slug: 'nightly', status: 'ok' }))
    expect((await run((s) => s.getNodeForApi('nightly'))).tags).toEqual(['probe.status.up'])
  })

  it('keeps check-ins and probe results on their own nodes', async () => {
    const { run, fails } = await setup()
    await run((s) => s.createNodeForApi(admin, JOB))
    await run((s) => s.createNodeForApi(admin, node('web')))
    expect(await fails((s) => s.recordCheckin({ slug: 'web', status: 'ok' }))).toBe(true)
    expect(
      await fails((s) =>
        s.applyNodeProbeStatus(admin, {
          slug: 'nightly',
          statusTag: 'probe.status.up',
          managedTags: ['probe.status.up', 'probe.status.down'],
          autoCreateTag: null,
          customFields: null,
        }),
      ),
    ).toBe(true)
  })
})

describe('jobs of a component', () => {
  const cloud = node('cloud', {
    'checkin.backup.max_age_minutes': 60,
    'checkin.updates.max_age_minutes': 60,
  })

  it('records results next to the probe status of the component', async () => {
    const { run, fails } = await setup()
    await run((s) => s.createNodeForApi(admin, cloud))
    const probe = () =>
      run((s) =>
        s.applyNodeProbeStatus(admin, {
          slug: 'cloud',
          statusTag: 'probe.status.up',
          managedTags: ['probe.status.up', 'probe.status.down'],
          autoCreateTag: { name: 'Up', description: '', color: null, lineWidth: null, lineStyle: null },
          customFields: null,
        }),
      )
    await probe()
    const tags = async () => (await run((s) => s.getNodeForApi('cloud'))).tags
    const report = (job: string, status: 'ok' | 'fail') =>
      run((s) => s.recordCheckin({ slug: 'cloud', job, status, message: status === 'fail' ? 'exit 1' : null }))

    await report('backup', 'fail')
    await report('updates', 'fail')
    await probe()
    expect(await tags()).toEqual(['job.failing', 'probe.status.up'])
    expect((await run((s) => s.getNodeForApi('cloud'))).customFields).toMatchObject({
      'checkin.backup.last_status': 'fail',
      'checkin.backup.message': 'exit 1',
    })
    await report('backup', 'ok')
    expect(await tags()).toEqual(['job.failing', 'probe.status.up'])
    await report('updates', 'ok')
    expect(await tags()).toEqual(['probe.status.up'])
    expect(await fails((s) => s.recordCheckin({ slug: 'cloud', job: 'other', status: 'ok' }))).toBe(true)
    expect(await fails((s) => s.recordCheckin({ slug: 'cloud', status: 'ok' }))).toBe(true)
  })

  it('gives every failing job its own tag, with its own alert level', async () => {
    const { run } = await setup()
    await run((s) =>
      s.createNodeForApi(admin, {
        ...cloud,
        customFields: { ...cloud.customFields, 'checkin.backup.tag': 'backup.failing' },
      }),
    )
    const tags = async () => (await run((s) => s.getNodeForApi('cloud'))).tags
    const report = (job: string, status: 'ok' | 'fail', tag?: string) =>
      run((s) => s.recordCheckin({ slug: 'cloud', job, status, ...(tag && { tag }) }))
    await report('backup', 'fail')
    const events: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => events.push(e))
    try {
      await report('updates', 'fail', 'vulnerability.exploited')
    } finally {
      unsub()
    }
    expect(events.at(-1)?.reason).toBe('probe:cloud:backup.failing+vulnerability.exploited')
    expect(await tags()).toEqual(['backup.failing', 'vulnerability.exploited'])
    await report('updates', 'fail', 'vulnerability.likely')
    expect(await tags()).toEqual(['backup.failing', 'vulnerability.likely'])
    await report('backup', 'ok')
    await report('updates', 'fail', 'probe.status.down')
    expect(await tags()).toEqual(['job.failing'])

    // The sweep creates the rest of the tags and follows a changed job.
    const patch = (customFields: Record<string, string>) =>
      run((s) =>
        s.patchNodeMeta(admin, { slug: 'cloud', tags: null, addTags: null, removeTags: null, customFields }),
      )
    await patch({ 'checkin.updates.last_tag': 'vulnerability.exploited' })
    await run((s) => s.markOverdueCheckins(Date.now()))
    expect(await tags()).toEqual(['vulnerability.exploited'])
    const defined = (await run((s) => s.getMeshSnapshot(null))).tags
    expect(defined.map((t) => [t.slug, t.alertLevel]).sort()).toEqual([
      ['backup.failing', 'warning'],
      ['job.failing', 'warning'],
      ['vulnerability.exploited', 'critical'],
      ['vulnerability.likely', 'warning'],
    ])
    await report('updates', 'ok')
    expect(await tags()).toEqual([])
  })

  it('counts a new job from when it was first seen, not from the age of the node', async () => {
    const { run } = await setup()
    await run((s) => s.createNodeForApi(admin, cloud))
    const start = Date.now() + 30 * 24 * 3_600_000
    expect(await run((s) => s.markOverdueCheckins(start))).toEqual([])
    expect(await run((s) => s.markOverdueCheckins(start + 59 * 60_000))).toEqual([])
    expect(await run((s) => s.markOverdueCheckins(start + 61 * 60_000))).toEqual([
      'cloud#backup',
      'cloud#updates',
    ])
    expect(await run((s) => s.markOverdueCheckins(start + 62 * 60_000))).toEqual([])
    const { tags, customFields } = await run((s) => s.getNodeForApi('cloud'))
    expect(tags).toEqual(['job.failing'])
    expect(customFields['checkin.backup.message']).toBe('never checked in (expected within 1h)')
  })
})

describe('managing nodes and edges through the API', () => {
  it('lets admins create and delete them, and nobody else', async () => {
    const { run, fails } = await setup()
    const edge = {
      source: 'nas',
      target: 'nightly',
      impact: 'hard',
      impactDescription: '',
      tags: [],
    } as const
    expect(await fails((s) => s.createNodeForApi(viewer, JOB))).toBe(true)
    await run((s) => s.createNodeForApi(admin, JOB))
    await run((s) => s.createNodeForApi(admin, node('nas')))
    expect(await fails((s) => s.createEdgeForApi(viewer, edge))).toBe(true)
    expect(await run((s) => s.createEdgeForApi(admin, edge))).toMatchObject({
      source: 'nas',
      target: 'nightly',
      impact: 'hard',
      type: 'hard',
    })
    expect(await fails((s) => s.createEdgeForApi(admin, edge))).toBe(true)
    expect(await fails((s) => s.deleteNode(viewer, 'nightly'))).toBe(true)
    await run((s) => s.deleteNode(admin, 'nightly'))
    expect(await run((s) => s.listEdgesForApi())).toEqual([])
    expect((await run((s) => s.listNodesForApi())).map((n) => n.slug)).toEqual(['nas'])
  })

  it('mutes alerts by tag, creating the tag when needed', async () => {
    const { run } = await setup()
    const created = await run((s) => s.createNodeForApi(admin, node('web')))
    const patched = await run((s) => 
      s.patchNodeMeta(admin, {
        slug: 'web',
        tags: null,
        addTags: ['alerts-muted'],
        removeTags: null,
        customFields: null,
      }),
    )
    expect(patched.tags).toEqual(['alerts-muted'])
    expect((await run((s) => s.getNodeForApi('web'))).tags).toEqual(['alerts-muted'])
    await run((s) => s.setAlertsMuted(admin, { componentId: created.id, muted: false }))
    expect((await run((s) => s.getNodeForApi('web'))).tags).toEqual([])
  })

  it('refuses setAlertsMuted when alerts-muted is a computed tag', async () => {
    const testStore = await createTestStore({ runSeed: false })
    opened.push(testStore)
    const layer = BlastMeshServiceLive.pipe(
      Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(testStore.store))),
    )
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        yield* svc.createTag(admin, {
          scope: 'node',
          slug: 'alerts-muted',
          name: 'Computed mute',
          description: '',
          color: null,
          lineWidth: null,
          lineStyle: null,
          animationType: null,
          computedRule: {
            source: { kind: 'active_outage', key: null, equals: null },
            direction: 'downstream',
            allowedDepTagSlugs: [],
            depTagWeights: {},
            minDistance: 1,
            maxDistance: 1,
            flagAsAlert: false,
          },
        })
        const created = yield* svc.createNodeForApi(admin, node('web'))
        return yield* svc.setAlertsMuted(admin, { componentId: created.id, muted: true })
      }).pipe(Effect.provide(layer)),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      const err = Cause.findErrorOption(exit.cause)
      expect(err._tag).toBe('Some')
      if (err._tag === 'Some') {
        expect(err.value._tag).toBe('ValidationError')
        expect('message' in err.value && err.value.message).toContain(
          'Invalid or computed node tag ID(s)',
        )
      }
    }
  })
})

describe('check-in token', () => {
  const saved = { ...process.env }
  beforeEach(() => {
    process.env['BLASTMESH_API_TOKEN'] = 'api-token'
    process.env['BLASTMESH_CHECKIN_TOKEN'] = 'checkin-token'
    process.env['DEV_AUTO_LOGIN'] = 'false'
  })
  afterEach(() => {
    process.env = { ...saved }
  })
  const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` })

  it('opens check-ins and nothing else', () => {
    expect(canReportCheckin(bearer('checkin-token'))).toBe(true)
    expect(canReportCheckin(bearer('api-token'))).toBe(true)
    expect(canReportCheckin(bearer('wrong'))).toBe(false)
    expect(canReportCheckin(new Headers())).toBe(false)
    expect(resolveSessionFromHeaders(bearer('checkin-token'))).toBeNull()
  })

  it('is not accepted when it is not configured', () => {
    delete process.env['BLASTMESH_CHECKIN_TOKEN']
    expect(canReportCheckin(bearer(''))).toBe(false)
    expect(canReportCheckin(bearer('undefined'))).toBe(false)
  })
})
