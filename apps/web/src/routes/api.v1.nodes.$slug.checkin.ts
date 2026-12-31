import { createFileRoute } from '@tanstack/react-router'
import { Effect } from 'effect'
import { CheckinBodySchema } from '@/domain/schema'
import { canReportCheckin } from '@/server/auth'
import { readJsonBody, runApiEffect, unauthorized } from '@/server/http'
import { BlastMeshService } from '@/server/service'

export const Route = createFileRoute('/api/v1/nodes/$slug/checkin')({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        if (!canReportCheckin(request.headers)) return unauthorized()
        const parsed = await readJsonBody(request, CheckinBodySchema)
        if ('error' in parsed) return parsed.error
        const query = new URL(request.url).searchParams
        return runApiEffect(
          Effect.gen(function* () {
            const svc = yield* BlastMeshService
            const res = yield* svc.recordCheckin({
              ...parsed.body,
              slug: params.slug,
              job: query.get('job') ?? undefined,
              graphSlug: query.get('graph') ?? undefined,
            })
            return { slug: res.slug, statusTag: res.statusTag }
          }),
        )
      },
    },
  },
})
