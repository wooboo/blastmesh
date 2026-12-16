import { Cause, Effect, Exit } from 'effect'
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
