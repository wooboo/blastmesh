import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { runApiEffect } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/edges')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            const edges = yield* svc.listEdgesForApi(graphSlug)
            return { edges }
          }),
        )
      },
    },
  },
})
