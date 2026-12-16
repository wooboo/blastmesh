import { createFileRoute } from '@tanstack/react-router'
import { checkDbHealth } from '@/db/client'
import { getAuthConfig } from '@/server/auth'

export const Route = createFileRoute('/healthz')({
  server: {
    handlers: {
      GET: async () => {
        const dbOk = checkDbHealth()
        const auth = getAuthConfig()
        return Response.json(
          {
            status: dbOk ? 'ok' : 'degraded',
            db: dbOk ? 'ok' : 'error',
            authMode: auth.mode,
            timestamp: new Date().toISOString(),
          },
          { status: dbOk ? 200 : 503 },
        )
      },
    },
  },
})
