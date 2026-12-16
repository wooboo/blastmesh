import { createFileRoute } from '@tanstack/react-router'
import { clearSessionCookie, getAuthConfig } from '@/server/auth'

export const Route = createFileRoute('/api/auth/logout')({
  server: {
    handlers: {
      POST: async () => {
        const config = getAuthConfig()
        const headers = new Headers({ 'Content-Type': 'application/json' })
        headers.append('Set-Cookie', clearSessionCookie())
        if (config.mode === 'dev') {
          headers.append(
            'Set-Cookie',
            'blastmesh_signed_out=1; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200',
          )
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers,
        })
      },
    },
  },
})
