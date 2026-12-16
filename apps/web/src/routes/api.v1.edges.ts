import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { runApiEffect } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/edges')({
  server: {
    handlers: {
      GET: async () =>
        runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            const edges = yield* svc.listEdgesForApi()
            return { edges }
          }),
        ),
    },
  },
})
