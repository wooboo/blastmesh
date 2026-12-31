import { createFileRoute } from '@tanstack/react-router'
import { Cause, Effect, Exit } from 'effect'
import { CreateNodeBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { readJsonBody, runApiEffect, unauthorized } from '@/server/http'
import { appRuntime } from '@/server/runtime'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/nodes')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        const exit = await appRuntime.runPromiseExit(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.listNodesForApi(graphSlug)
          }),
        )

        if (Exit.isSuccess(exit)) {
          return new Response(JSON.stringify({ nodes: exit.value }), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          })
        }

        const failure = Cause.findErrorOption(exit.cause)
        const message =
          failure._tag === 'Some'
            ? failure.value.message
            : 'Failed to load nodes'
        return new Response(JSON.stringify({ error: message }), {
          status: 500,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        })
      },

      POST: async ({ request }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) return unauthorized()
        const parsed = await readJsonBody(request, CreateNodeBodySchema, {
          description: '',
          tier: 1,
          tags: [],
          customFields: {},
        })
        if ('error' in parsed) return parsed.error
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.createNodeForApi(user, {
              ...parsed.body,
              graphSlug,
            })
          }),
        )
      },
    },
  },
})
