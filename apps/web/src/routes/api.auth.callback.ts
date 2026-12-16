import { createFileRoute } from '@tanstack/react-router'
import {
  OIDC_FLOW_COOKIE_NAME,
  completeOidcCallback,
  getAuthConfig,
  serializeSessionCookie,
} from '@/server/auth'

export const Route = createFileRoute('/api/auth/callback')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const config = getAuthConfig()
        if (config.mode !== 'oidc') {
          return Response.json(
            { error: 'OIDC is not configured' },
            { status: 400 },
          )
        }
        try {
          const user = await completeOidcCallback(
            new URL(request.url),
            request.headers,
            config,
          )
          const headers = new Headers({ Location: '/' })
          headers.append(
            'Set-Cookie',
            serializeSessionCookie(user, config.sessionSecret),
          )
          headers.append(
            'Set-Cookie',
            `${OIDC_FLOW_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
          )
          return new Response(null, { status: 302, headers })
        } catch (err) {
          const message =
            err instanceof Error ? err.message : 'OIDC callback failed'
          return Response.json({ error: message }, { status: 401 })
        }
      },
    },
  },
})
