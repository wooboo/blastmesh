import { createFileRoute } from '@tanstack/react-router'
import { Cause, Effect, Exit, Schema } from 'effect'
import type { DomainError } from '@/domain/errors'
import { ApplyNodeProbeStatusBodySchema } from '@/domain/schema'
import { resolveSessionFromHeaders } from '@/server/auth'
import { appRuntime } from '@/server/runtime'
import { BlastMeshService } from '@/server/service'

function statusCodeForDomainError(err: DomainError): number {
  switch (err._tag) {
    case 'ValidationError':
      return 400
    case 'ForbiddenError':
      return 403
    case 'NotFoundError':
      return 404
    case 'ConflictError':
      return 409
    case 'DbError':
      return 500
  }
}

export const Route = createFileRoute('/api/v1/nodes/$slug/probe-status')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) {
          return new Response(
            JSON.stringify({
              error: 'Authentication required (provide Authorization: Bearer <token>).',
            }),
            {
              status: 401,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            },
          )
        }

        let rawBody: unknown
        try {
          rawBody = await request.json()
        } catch {
          return new Response(
            JSON.stringify({ error: 'Invalid JSON request body.' }),
            {
              status: 400,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            },
          )
        }

        const rawObj =
          typeof rawBody === 'object' && rawBody !== null
            ? (rawBody as Record<string, unknown>)
            : {}
        const normalized = {
          statusTag: rawObj.statusTag,
          managedTags: Array.isArray(rawObj.managedTags)
            ? rawObj.managedTags
            : [],
          autoCreateTag: rawObj.autoCreateTag ?? null,
          customFields: rawObj.customFields ?? null,
        }

        let body: typeof ApplyNodeProbeStatusBodySchema.Type
        try {
          body = Schema.decodeUnknownSync(ApplyNodeProbeStatusBodySchema)(
            normalized,
          )
        } catch (err) {
          return new Response(
            JSON.stringify({
              error: `Invalid payload: ${err instanceof Error ? err.message : String(err)}`,
            }),
            {
              status: 400,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            },
          )
        }

        const graphSlug =
          new URL(request.url).searchParams.get('graph') ?? undefined
        const exit = await appRuntime.runPromiseExit(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.applyNodeProbeStatus(user, {
              ...body,
              slug: params.slug,
              graphSlug,
            })
          }),
        )

        if (Exit.isSuccess(exit)) {
          return new Response(JSON.stringify(exit.value), {
            status: 200,
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            },
          })
        }

        const failure = Cause.findErrorOption(exit.cause)
        if (failure._tag === 'Some') {
          const err = failure.value
          return new Response(
            JSON.stringify({
              error:
                err._tag === 'NotFoundError'
                  ? `${err.entity} "${err.id}" was not found.`
                  : err.message,
            }),
            {
              status: statusCodeForDomainError(err),
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            },
          )
        }

        return new Response(
          JSON.stringify({ error: 'Unexpected error updating probe status.' }),
          {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          },
        )
      },
    },
  },
})
