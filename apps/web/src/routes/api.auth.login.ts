import { createFileRoute } from '@tanstack/react-router'
import { getAuthConfig, startOidcLogin } from '@/server/auth'

export const Route = createFileRoute('/api/auth/login')({
  server: {
    handlers: {
      GET: async () => {
        const config = getAuthConfig()
        if (config.mode !== 'oidc') {
          return Response.json(
            {
              error:
                'OIDC is not configured. Use the dev-token sign-in dialog in local development.',
            },
            { status: 400 },
          )
        }
        const { redirectUrl, flowCookie } = await startOidcLogin(config)
        return new Response(null, {
          status: 302,
          headers: {
            Location: redirectUrl,
            'Set-Cookie': flowCookie,
          },
        })
      },
    },
  },
})
