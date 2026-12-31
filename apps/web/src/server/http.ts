import { Cause, Effect, Exit, Schema } from 'effect'
import type { DomainError } from '@/domain/errors'
import { appRuntime } from './runtime'
import type { BlastMeshService } from './service'

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

export function statusForDomainError(err: DomainError): number {
  switch (err._tag) {
    case 'ValidationError':
      return 400
    case 'ForbiddenError':
      return 403
    case 'NotFoundError':
      return 404
    case 'ConflictError':
      return 409
    case 'DbError':
      return 500
  }
}

export async function runApiEffect<A>(
  program: Effect.Effect<A, DomainError, BlastMeshService>,
): Promise<Response> {
  const exit = await appRuntime.runPromiseExit(program)
  if (Exit.isSuccess(exit)) {
    return jsonResponse(exit.value, 200)
  }

  const failure = Cause.findErrorOption(exit.cause)
  if (failure._tag === 'Some') {
    const err = failure.value
    const message =
      err._tag === 'NotFoundError'
        ? `${err.entity} "${err.id}" was not found.`
        : err.message
    return jsonResponse({ error: message }, statusForDomainError(err))
  }

  return jsonResponse({ error: 'Unexpected server error.' }, 500)
}

/** Parses a JSON body, or returns the 400 response to send back. */
export async function readJsonBody<S extends Schema.Top & { readonly DecodingServices: never }>(
  request: Request,
  schema: S,
  defaults: Record<string, unknown> = {},
): Promise<{ readonly body: S['Type'] } | { readonly error: Response }> {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return { error: jsonResponse({ error: 'Invalid JSON request body.' }, 400) }
  }
  const obj = typeof raw === 'object' && raw !== null ? raw : {}
  try {
    return { body: Schema.decodeUnknownSync(schema)({ ...defaults, ...obj }) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { error: jsonResponse({ error: `Invalid payload: ${message}` }, 400) }
  }
}

export function unauthorized(): Response {
  return jsonResponse(
    { error: 'Authentication required (provide Authorization: Bearer <token>).' },
    401,
  )
}
