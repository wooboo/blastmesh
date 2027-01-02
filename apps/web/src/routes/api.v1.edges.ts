import { createFileRoute } from '@tanstack/react-router'
import { Effect, Schema } from 'effect'
import { resolveDependencyImpactInput } from '@/domain/impact'
import { CreateEdgeBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { jsonResponse, runApiEffect, unauthorized } from '@/server/http'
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

        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return jsonResponse({ error: 'Invalid JSON request body.' }, 400)
        }
        const obj =
          typeof raw === 'object' && raw !== null && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {}

        const resolved = resolveDependencyImpactInput(
          { impact: obj.impact, type: obj.type },
          { context: 'POST /api/v1/edges' },
        )
        if (!resolved.ok) {
          return jsonResponse({ error: resolved.error }, 400)
        }

        let body: typeof CreateEdgeBodySchema.Type
        try {
          body = Schema.decodeUnknownSync(CreateEdgeBodySchema)({
            impactDescription: '',
            tags: [],
            ...obj,
            impact: resolved.impact,
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          return jsonResponse({ error: `Invalid payload: ${message}` }, 400)
        }

        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.createEdgeForApi(user, {
              ...body,
              graphSlug,
            })
          }),
        )
      },
    },
  },
})
