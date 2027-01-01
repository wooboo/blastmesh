import { Data } from 'effect'

export class NotFoundError extends Data.TaggedError('NotFoundError')<{
  readonly entity: string
  readonly id: string
}> {}

export class ForbiddenError extends Data.TaggedError('ForbiddenError')<{
  readonly message: string
}> {}

export class ValidationError extends Data.TaggedError('ValidationError')<{
  readonly message: string
}> {}

export class ConflictError extends Data.TaggedError('ConflictError')<{
  readonly message: string
}> {}

export class DbError extends Data.TaggedError('DbError')<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type DomainError =
  | NotFoundError
  | ForbiddenError
  | ValidationError
  | ConflictError
  | DbError

export function isDomainError(err: unknown): err is DomainError {
  return (
    err instanceof NotFoundError ||
    err instanceof ForbiddenError ||
    err instanceof ValidationError ||
    err instanceof ConflictError ||
    err instanceof DbError
  )
}
