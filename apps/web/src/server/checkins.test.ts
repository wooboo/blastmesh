import { Effect, Exit, Layer } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDatabase } from '@/db/client'
import type { SessionUser } from '@/domain/schema'
import { canReportCheckin, resolveSessionFromHeaders } from './auth'
import { BlastMeshRepo, makeSqliteRepo } from './repo'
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

function setup() {
  const { db } = createDatabase(':memory:', { runSeed: false })
  const layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeSqliteRepo(db))),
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
    const { run } = setup()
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
    const { run } = setup()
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
    const { run, fails } = setup()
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

describe('managing nodes and edges through the API', () => {
  it('lets admins create and delete them, and nobody else', async () => {
    const { run, fails } = setup()
    const edge = {
      source: 'nas',
      target: 'nightly',
      type: 'hard',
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
      type: 'hard',
    })
    expect(await fails((s) => s.createEdgeForApi(admin, edge))).toBe(true)
    expect(await fails((s) => s.deleteNode(viewer, 'nightly'))).toBe(true)
    await run((s) => s.deleteNode(admin, 'nightly'))
    expect(await run((s) => s.listEdgesForApi())).toEqual([])
    expect((await run((s) => s.listNodesForApi())).map((n) => n.slug)).toEqual(['nas'])
  })

  it('mutes alerts by tag, creating the tag when needed', async () => {
    const { run } = setup()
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
