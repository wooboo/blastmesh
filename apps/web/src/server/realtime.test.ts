import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LiveUpdates } from '@/db/client'
import {
  attachLiveUpdates,
  closeRealtimeStreams,
  detachLiveUpdates,
  publishMeshEvent,
  registerRealtimeStream,
  subscribeMeshEvents,
  type MeshRealtimeEvent,
} from './realtime'

function makeFakeLiveUpdates() {
  const sent: Array<string> = []
  let onMessage: ((payload: string) => void) | null = null
  let onReconnect: (() => void) | null = null
  let sendError: Error | null = null

  const liveUpdates: LiveUpdates = {
    send: async (payload) => {
      if (sendError) throw sendError
      sent.push(payload)
    },
    listen: (msg, reconnect) => {
      onMessage = msg
      onReconnect = reconnect
    },
    stop: async () => {},
  }

  return {
    liveUpdates,
    sent,
    deliver: (payload: string) => onMessage?.(payload),
    triggerReconnect: () => onReconnect?.(),
    failNextSend: (err: Error | null) => {
      sendError = err
    },
  }
}

afterEach(() => {
  detachLiveUpdates()
  closeRealtimeStreams()
})

describe('realtime event bus with LiveUpdates', () => {
  it('reaches local subscribers synchronously, sends remotely, and ignores its own origin', () => {
    const fake = makeFakeLiveUpdates()
    attachLiveUpdates(fake.liveUpdates)

    const seen: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => seen.push(e))
    try {
      const published = publishMeshEvent({
        type: 'mesh.updated',
        reason: 'component:created:api',
        componentSlugs: ['api'],
      })

      expect(seen).toEqual([published])
      expect(fake.sent).toHaveLength(1)

      const wire = JSON.parse(fake.sent[0]!) as Record<string, unknown>
      expect(wire.type).toBe('mesh.updated')
      expect(wire.reason).toBe('component:created:api')
      expect(wire.componentSlugs).toEqual(['api'])
      expect(typeof wire.origin).toBe('string')

      // Echoing our own payload back over LISTEN is ignored.
      fake.deliver(fake.sent[0]!)
      expect(seen).toHaveLength(1)
    } finally {
      unsub()
    }
  })

  it('publishes remote events locally with a local id and never re-sends them', () => {
    const fake = makeFakeLiveUpdates()
    attachLiveUpdates(fake.liveUpdates)

    const seen: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => seen.push(e))
    try {
      fake.deliver(
        JSON.stringify({
          origin: 'other-replica',
          type: 'probe.updated',
          reason: 'probe:api:up',
          componentSlugs: ['api'],
          tagSlug: 'probe.status.up',
          timestamp: '2026-01-01T00:00:00.000Z',
        }),
      )

      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({
        type: 'probe.updated',
        reason: 'probe:api:up',
        componentSlugs: ['api'],
        tagSlug: 'probe.status.up',
      })
      expect(typeof seen[0]!.id).toBe('number')
      expect(fake.sent).toHaveLength(0)
    } finally {
      unsub()
    }
  })

  it('keeps schedule.transition local and never sends it to other replicas', () => {
    const fake = makeFakeLiveUpdates()
    attachLiveUpdates(fake.liveUpdates)

    const seen: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => seen.push(e))
    try {
      publishMeshEvent({
        type: 'schedule.transition',
        reason: 'schedule:boundary',
        componentSlugs: ['api'],
      })

      expect(seen).toHaveLength(1)
      expect(seen[0]!.type).toBe('schedule.transition')
      expect(fake.sent).toHaveLength(0)
    } finally {
      unsub()
    }
  })

  it('omits componentSlugs when the payload would exceed PostgreSQL 8000-byte limit', () => {
    const fake = makeFakeLiveUpdates()
    attachLiveUpdates(fake.liveUpdates)

    const manySlugs = Array.from({ length: 500 }, (_, i) => `component-with-long-slug-${i}`)
    const seen: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => seen.push(e))
    try {
      publishMeshEvent({
        type: 'mesh.updated',
        reason: 'graph:imported:default',
        componentSlugs: manySlugs,
      })

      // Local browsers still receive the full event.
      expect(seen[0]!.componentSlugs).toEqual(manySlugs)
      expect(fake.sent).toHaveLength(1)
      expect(Buffer.byteLength(fake.sent[0]!, 'utf8')).toBeLessThan(8000)

      const wire = JSON.parse(fake.sent[0]!) as Record<string, unknown>
      expect(wire.componentSlugs).toBeUndefined()
      expect(wire.reason).toBe('graph:imported:default')
    } finally {
      unsub()
    }
  })

  it('publishes a local mesh.updated after a listener reconnect without sending it on', () => {
    const fake = makeFakeLiveUpdates()
    attachLiveUpdates(fake.liveUpdates)

    const seen: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => seen.push(e))
    try {
      fake.triggerReconnect()
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({
        type: 'mesh.updated',
        reason: 'live-updates:reconnected',
      })
      expect(fake.sent).toHaveLength(0)
    } finally {
      unsub()
    }
  })

  it('logs send failures once without failing the caller', async () => {
    const fake = makeFakeLiveUpdates()
    fake.failNextSend(new Error('connection terminated'))
    attachLiveUpdates(fake.liveUpdates)

    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const event = publishMeshEvent({
        type: 'mesh.updated',
        reason: 'component:updated:api',
      })
      expect(event.reason).toBe('component:updated:api')
      await vi.waitFor(() => {
        expect(errSpy).toHaveBeenCalledTimes(1)
      })
      expect(errSpy).toHaveBeenCalledWith(
        '[realtime] failed to notify other replicas:',
        'connection terminated',
      )
    } finally {
      errSpy.mockRestore()
    }
  })

  it('closes all registered SSE streams on shutdown', () => {
    const a = vi.fn()
    const b = vi.fn()
    const unregA = registerRealtimeStream(a)
    registerRealtimeStream(b)
    unregA()

    closeRealtimeStreams()
    expect(a).not.toHaveBeenCalled()
    expect(b).toHaveBeenCalledTimes(1)
  })
})
