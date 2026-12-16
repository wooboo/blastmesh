import crypto from 'node:crypto'
import { createFileRoute } from '@tanstack/react-router'
import { Schema } from 'effect'
import { RoleSchema } from '@/domain/schema'
import {
  getAuthConfig,
  makeDevUser,
  serializeSessionCookie,
} from '@/server/auth'

const DevLoginBodySchema = Schema.Struct({
  token: Schema.String,
  role: RoleSchema,
})

export const Route = createFileRoute('/api/auth/dev-login')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const config = getAuthConfig()
        if (config.mode !== 'dev' || !config.devToken) {
          return Response.json(
            { error: 'Dev token login is disabled.' },
            { status: 403 },
          )
        }

        let body: typeof DevLoginBodySchema.Type
        try {
          const raw = (await request.json()) as unknown
          body = Schema.decodeUnknownSync(DevLoginBodySchema)(raw)
        } catch {
          return Response.json(
            { error: 'Invalid request body. Provide token and role.' },
            { status: 400 },
          )
        }

        const provided = Buffer.from(body.token.trim())
        const expected = Buffer.from(config.devToken)
        if (
          provided.length !== expected.length ||
          !crypto.timingSafeEqual(provided, expected)
        ) {
          return Response.json(
            { error: 'Invalid development token.' },
            { status: 401 },
          )
        }

        const user = makeDevUser(body.role)
        const headers = new Headers({ 'Content-Type': 'application/json' })
        headers.append(
          'Set-Cookie',
          serializeSessionCookie(user, config.sessionSecret, false),
        )
        headers.append(
          'Set-Cookie',
          'blastmesh_signed_out=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
        )

        return new Response(JSON.stringify({ user }), {
          status: 200,
          headers,
        })
      },
    },
  },
})
