import { createFileRoute } from '@tanstack/react-router'

/** Liveness probe: answers 200 while the process runs and never touches the database. */
export function livezResponse(): Response {
  return Response.json({ status: 'ok' }, { status: 200 })
}

export const Route = createFileRoute('/livez')({
  server: {
    handlers: {
      GET: livezResponse,
    },
  },
})
