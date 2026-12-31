import { createFileRoute } from '@tanstack/react-router'
import { DEFAULT_RECIPIENT_ID } from '@/domain/alert-routing'
import { parseSeverity } from '@/domain/severity'
import { sendTestNotification } from '@/server/alerts/engine'
import { resolveSessionFromHeaders } from '@/server/auth'
import { jsonResponse, unauthorized } from '@/server/http'

export const Route = createFileRoute('/api/v1/alerts/send-test')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const user = resolveSessionFromHeaders(request.headers)
        if (!user) return unauthorized()
        if (user.role !== 'admin') {
          return jsonResponse({ error: 'Only admins can send a test.' }, 403)
        }
        const params = new URL(request.url).searchParams
        const recipientId = params.get('recipient') ?? DEFAULT_RECIPIENT_ID
        const severity = parseSeverity(params.get('severity') ?? 'warning')
        if (!severity) {
          return jsonResponse({ error: 'severity must be critical, warning or info.' }, 400)
        }
        try {
          return jsonResponse(await sendTestNotification(recipientId, severity))
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Test failed.'
          return jsonResponse({ error: message }, 409)
        }
      },
    },
  },
})
