import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { matchScheduledTagRule } from '@/domain/tag-schedules'
import {
  ensureScheduleTicker,
  registerRealtimeStream,
  subscribeMeshEvents,
  type MeshRealtimeEvent,
} from '@/server/realtime'
import { appRuntime } from '@/server/runtime'
import { BlastMeshService } from '@/server/service'

async function computeScheduleFingerprint(): Promise<{
  readonly fingerprint: string
  readonly affectedSlugs: ReadonlyArray<string>
}> {
  return appRuntime.runPromise(
    Effect.gen(function* () {
      const svc = yield* BlastMeshService
      const allGraphs = yield* svc.listGraphs()

      const affectedSlugs = new Set<string>()
      const parts: Array<string> = []

      for (const graph of allGraphs) {
        const snapshot = yield* svc.getMeshSnapshot(null, graph.slug)
        // A graph deleted since it was listed comes back as another one.
        if (snapshot.graph.id !== graph.id) continue
        const { tags, customFields, components, tagScheduleEval: evalRes } =
          snapshot
        const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
        const compSlugById = new Map(components.map((c) => [c.id, c.slug]))

        for (const item of evalRes.items) {
          parts.push(`${graph.id}:${item.schedule.id}:${item.phase}`)
          if (item.phase === 'active' || item.phase === 'upcoming') {
            const slug = compSlugById.get(item.schedule.componentId)
            if (slug) affectedSlugs.add(slug)
          }
        }

        for (const tag of tags) {
          if (tag.computedRule?.source.kind !== 'scheduled_tag') continue
          for (const comp of components) {
            const m = matchScheduledTagRule({
              componentId: comp.id,
              tagSlug: tag.computedRule.source.key,
              leadTimeMinutes: tag.computedRule.source.leadTimeMinutes,
              tagSlugById,
              evaluation: evalRes,
            })
            if (m) {
              parts.push(`${graph.id}:ctag:${tag.id}:${comp.id}:${m.schedule.id}`)
              affectedSlugs.add(comp.slug)
            }
          }
        }

        for (const cf of customFields) {
          if (cf.computedRule?.source.kind !== 'scheduled_tag') continue
          for (const comp of components) {
            const m = matchScheduledTagRule({
              componentId: comp.id,
              tagSlug: cf.computedRule.source.key,
              leadTimeMinutes: cf.computedRule.source.leadTimeMinutes,
              tagSlugById,
              evaluation: evalRes,
            })
            if (m) {
              parts.push(`${graph.id}:cfield:${cf.id}:${comp.id}:${m.schedule.id}`)
              affectedSlugs.add(comp.slug)
            }
          }
        }
      }

      parts.sort()
      return {
        fingerprint: parts.join('|'),
        affectedSlugs: Array.from(affectedSlugs),
      }
    }),
  )
}

function encodeSseFrame(event: MeshRealtimeEvent): Uint8Array {
  const payload = `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
  return new TextEncoder().encode(payload)
}

export const Route = createFileRoute('/api/v1/stream')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        ensureScheduleTicker(computeScheduleFingerprint, 15_000)

        const encoder = new TextEncoder()
        let cleanup: (() => void) | null = null

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false

            const safeEnqueue = (chunk: Uint8Array) => {
              if (closed) return
              try {
                controller.enqueue(chunk)
              } catch {
                close()
              }
            }

            let unregisterStream: (() => void) | null = null

            const close = () => {
              if (closed) return
              closed = true
              clearInterval(heartbeat)
              unsubscribe()
              unregisterStream?.()
              unregisterStream = null
              try {
                controller.close()
              } catch {
                // Already closed
              }
            }

            // Send initial connected frame immediately
            safeEnqueue(
              encodeSseFrame({
                id: 0,
                type: 'connected',
                reason: 'stream:open',
                timestamp: new Date().toISOString(),
              }),
            )

            const unsubscribe = subscribeMeshEvents((evt) => {
              safeEnqueue(encodeSseFrame(evt))
            })

            const heartbeat = setInterval(() => {
              safeEnqueue(encoder.encode(': keepalive\n\n'))
            }, 25_000)
            if (typeof heartbeat.unref === 'function') {
              heartbeat.unref()
            }

            unregisterStream = registerRealtimeStream(close)
            cleanup = close
            request.signal.addEventListener('abort', close, { once: true })
          },
          cancel() {
            cleanup?.()
          },
        })

        return new Response(stream, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          },
        })
      },
    },
  },
})
