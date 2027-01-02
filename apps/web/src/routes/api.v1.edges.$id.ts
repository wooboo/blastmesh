import { createFileRoute } from '@tanstack/react-router'
import { Effect, Schema } from 'effect'
import { resolveDependencyImpactInput, type DependencyImpact } from '@/domain/impact'
import { PatchEntityMetaBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { jsonResponse, runApiEffect } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/edges/$id')({
  server: {
    handlers: {
      PATCH: async ({ request, params }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) {
          return jsonResponse(
            {
              error:
                'Authentication required (provide Authorization: Bearer <token>).',
            },
            401,
          )
        }

        let rawBody: unknown
        try {
          rawBody = await request.json()
        } catch {
          return jsonResponse({ error: 'Invalid JSON request body.' }, 400)
        }

        const obj =
          typeof rawBody === 'object' && rawBody !== null && !Array.isArray(rawBody)
            ? (rawBody as Record<string, unknown>)
            : {}

        let impact: DependencyImpact | undefined
        if (obj.impact !== undefined || obj.type !== undefined) {
          const resolved = resolveDependencyImpactInput(
            { impact: obj.impact, type: obj.type },
            { context: 'PATCH /api/v1/edges/:id' },
          )
          if (!resolved.ok) {
            return jsonResponse({ error: resolved.error }, 400)
          }
          impact = resolved.impact
        }

        let body: typeof PatchEntityMetaBodySchema.Type
        try {
          body = Schema.decodeUnknownSync(PatchEntityMetaBodySchema)({
            tags: obj.tags ?? null,
            addTags: obj.addTags ?? null,
            removeTags: obj.removeTags ?? null,
            customFields: obj.customFields ?? null,
          })
        } catch (err) {
          return jsonResponse(
            {
              error: `Invalid payload: ${err instanceof Error ? err.message : String(err)}`,
            },
            400,
          )
        }

        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.patchEdgeMeta(user, {
              ...body,
              ...(impact !== undefined ? { impact } : {}),
              id: params.id,
            })
          }),
        )
      },
    },
  },
})
