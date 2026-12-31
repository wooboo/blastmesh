import { createFileRoute } from '@tanstack/react-router'
import { DEFAULT_RECIPIENT_ID } from '@/domain/alert-routing'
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
        const recipientId =
          new URL(request.url).searchParams.get('recipient') ??
          DEFAULT_RECIPIENT_ID
        try {
          return jsonResponse(await sendTestNotification(recipientId))
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Test failed.'
          return jsonResponse({ error: message }, 409)
        }
      },
    },
  },
})
