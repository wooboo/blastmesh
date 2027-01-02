import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { CreateEdgeBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { readJsonBody, runApiEffect, unauthorized } from '@/server/http'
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

      POST: async ({ request }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) return unauthorized()
        const parsed = await readJsonBody(request, CreateEdgeBodySchema, {
          impactDescription: '',
          tags: [],
          customFields: {},
        })
        if ('error' in parsed) return parsed.error
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.createEdgeForApi(user, {
              ...parsed.body,
              graphSlug,
            })
          }),
        )
      },
    },
  },
})
