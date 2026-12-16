import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { appRuntime } from '@/server/runtime'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/graph/export')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url)
        const includeEvents = url.searchParams.get('includeEvents') !== 'false'
        const graphSlug = url.searchParams.get('graph') ?? undefined
        const payload = await appRuntime.runPromise(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.exportGraph({ includeEvents, graphSlug })
          }),
        )
        const body = `${JSON.stringify(payload, null, 2)}\n`
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="blastmesh-graph.json"',
            'Cache-Control': 'no-store',
          },
        })
      },
    },
  },
})
