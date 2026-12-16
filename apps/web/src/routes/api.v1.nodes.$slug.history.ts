import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { runApiEffect } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/nodes/$slug/history')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const url = new URL(request.url)
        const rawLimit = Number(url.searchParams.get('limit') ?? '100')
        const limit = Number.isFinite(rawLimit)
          ? Math.max(1, Math.min(500, Math.round(rawLimit)))
          : 100
        const graphSlug = url.searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            const history = yield* svc.listNodeHistoryBySlug(
              params.slug,
              limit,
              graphSlug,
            )
            return { slug: params.slug, history }
          }),
        )
      },
    },
  },
})
