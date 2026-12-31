import { createFileRoute } from '@tanstack/react-router'
import { Effect, Schema } from 'effect'
import { PatchEntityMetaBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { jsonResponse, runApiEffect, unauthorized } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/nodes/$slug')({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.getNodeForApi(params.slug, graphSlug)
          }),
        )
      },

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
          typeof rawBody === 'object' && rawBody !== null
            ? (rawBody as Record<string, unknown>)
            : {}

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

        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.patchNodeMeta(user, {
              ...body,
              slug: params.slug,
              graphSlug,
            })
          }),
        )
      },

      DELETE: async ({ request, params }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) return unauthorized()
        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.deleteNode(user, params.slug, graphSlug)
          }),
        )
      },
    },
  },
})
