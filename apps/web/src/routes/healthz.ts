import { createFileRoute } from '@tanstack/react-router'
import { checkDbHealth } from '@/db/client'
import { getAlertEngineHealth } from '@/server/alerts/engine'
import { getAuthConfig } from '@/server/auth'
import { APP_COMMIT, APP_VERSION } from '@/lib/version'

export const Route = createFileRoute('/healthz')({
  server: {
    handlers: {
      GET: async () => {
        const dbOk = await checkDbHealth()
        const alerts = getAlertEngineHealth()
        const ok = dbOk && alerts.status !== 'stalled'
        const auth = getAuthConfig()
        return Response.json(
          {
            status: ok ? 'ok' : 'degraded',
            version: APP_VERSION,
            commit: APP_COMMIT || null,
            db: dbOk ? 'ok' : 'error',
            alerts,
            authMode: auth.mode,
            timestamp: new Date().toISOString(),
          },
          { status: ok ? 200 : 503 },
        )
      },
    },
  },
})
