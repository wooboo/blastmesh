import { createFileRoute } from '@tanstack/react-router'
import { checkDbHealth } from '@/db/client'
import { getAlertEngineHealth, type AlertEngineHealth } from '@/server/alerts/engine'
import { getAuthConfig } from '@/server/auth'
import { APP_COMMIT, APP_VERSION } from '@/lib/version'

export async function healthzResponse(deps?: {
  readonly checkDb?: () => Promise<boolean>
  readonly checkAlerts?: () => Promise<AlertEngineHealth>
}): Promise<Response> {
  const dbOk = await (deps?.checkDb ?? checkDbHealth)()
  const alerts = await (deps?.checkAlerts ?? getAlertEngineHealth)()
  const ok = dbOk && alerts.status !== 'stalled' && alerts.status !== 'unknown'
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
}

export const Route = createFileRoute('/healthz')({
  server: {
    handlers: {
      GET: () => healthzResponse(),
    },
  },
})
