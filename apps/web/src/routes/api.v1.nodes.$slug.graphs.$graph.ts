import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { resolveSessionFromHeaders } from '@/server/auth'
import { runApiEffect, unauthorized } from '@/server/http'
import { BlastMeshService } from '@/server/service'

async function setNodeOnGraph(
  request: Request,
  params: { readonly slug: string; readonly graph: string },
  shown: boolean,
): Promise<Response> {
  const user = resolveSessionFromHeaders(request.headers)
  if (!user) return unauthorized()
  return runApiEffect(
    Effect.gen(function* () {
      const svc = yield* BlastMeshService
      return yield* svc.setNodeOnGraph(user, { slug: params.slug, graphSlug: params.graph, shown })
    }),
  )
}

export const Route = createFileRoute('/api/v1/nodes/$slug/graphs/$graph')({
  server: {
    handlers: {
      PUT: ({ request, params }) => setNodeOnGraph(request, params, true),
      DELETE: ({ request, params }) => setNodeOnGraph(request, params, false),
    },
  },
})
