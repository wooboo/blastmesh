import { createFileRoute } from '@tanstack/react-router'
import { getAlertsOverview } from '@/server/alerts/engine'
import { jsonResponse } from '@/server/http'

export const Route = createFileRoute('/api/v1/alerts')({
  server: {
    handlers: {
      // Recipients stay out of the API: an ntfy topic works like a password.
      GET: async () => jsonResponse(await getAlertsOverview(false)),
    },
  },
})
