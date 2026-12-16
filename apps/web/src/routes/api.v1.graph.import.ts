import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { resolveSessionFromHeaders } from '@/server/auth'
import { jsonResponse, runApiEffect } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/graph/import')({
  server: {
    handlers: {
      POST: async ({ request }) => {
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

        const rawText = await request.text()
        if (!rawText.trim()) {
          return jsonResponse({ error: 'Empty request body.' }, 400)
        }

        // Accept either raw GraphExportV1 JSON or { json: "..." }
        let jsonString = rawText
        try {
          const parsed = JSON.parse(rawText) as unknown
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            typeof (parsed as { json?: unknown }).json === 'string' &&
            !('components' in parsed)
          ) {
            jsonString = (parsed as { json: string }).json
          }
        } catch {
          return jsonResponse({ error: 'Invalid JSON request body.' }, 400)
        }

        const url = new URL(request.url)
        const graphId = url.searchParams.get('graph') ?? undefined
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            return yield* svc.importGraph(user, { graphId, json: jsonString })
          }),
        )
      },
    },
  },
})
