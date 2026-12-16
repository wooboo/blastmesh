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
          const isHttps =
            config.oidc?.redirectUri.startsWith('https://') ||
            request.headers.get('x-forwarded-proto') === 'https'
          headers.append(
            'Set-Cookie',
            serializeSessionCookie(user, config.sessionSecret, isHttps),
          )
          headers.append(
            'Set-Cookie',
            `${OIDC_FLOW_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`,
          )
          return new Response(null, { status: 302, headers })
        } catch (err) {
          console.error('[auth] OIDC callback failed:', err)
          const message =
            err instanceof Error ? err.message : 'OIDC callback failed'
          return Response.json({ error: message }, { status: 401 })
        }
      },
    },
  },
})
