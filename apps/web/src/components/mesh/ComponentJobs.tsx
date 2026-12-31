import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Clock } from 'lucide-react'
import {
  describeJobFailure,
  isJobFailing,
  type ComponentJob,
} from '@/domain/jobs'
import { formatMinutesCompact } from '@/domain/tag-schedules'

/** Rendered after hydration only, because it depends on the current time. */
function LastReport({ job }: { readonly job: ComponentJob }) {
  const [text, setText] = useState('')
  useEffect(() => {
    const update = () => {
      if (job.lastAt === null) return setText('no report yet')
      const minutes = Math.round((Date.now() - Date.parse(job.lastAt)) / 60_000)
      setText(minutes < 1 ? 'just now' : `${formatMinutesCompact(minutes)} ago`)
    }
    update()
    const timer = setInterval(update, 60_000)
    return () => clearInterval(timer)
  }, [job.lastAt])
  return (
    <time
      dateTime={job.lastAt ?? undefined}
      title={`Expected every ${formatMinutesCompact(Math.round(job.maxAgeMinutes))}`}
      className="shrink-0 text-muted-foreground"
    >
      {text}
    </time>
  )
}

/** Backups and other jobs that belong to the component. */
export function ComponentJobs({
  jobs,
}: {
  readonly jobs: ReadonlyArray<ComponentJob>
}) {
  if (jobs.length === 0) return null
  return (
    <section className="rounded-lg border bg-card p-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        Jobs
      </h3>
      <ul className="mt-1 divide-y">
        {jobs.map((job) => {
          const failing = isJobFailing(job)
          const Icon = failing
            ? AlertTriangle
            : job.status === 'ok'
              ? CheckCircle2
              : Clock
          return (
            <li key={job.id} className="py-2 text-xs last:pb-0">
              <div className="flex items-center gap-2">
                <Icon
                  role="img"
                  aria-label={
                    failing ? 'Failing' : job.status === 'ok' ? 'OK' : 'Waiting'
                  }
                  className="h-3.5 w-3.5 shrink-0"
                  style={{
                    color: failing
                      ? 'var(--status-outage)'
                      : job.status === 'ok'
                        ? 'var(--status-operational)'
                        : 'var(--muted-foreground)',
                  }}
                />
                <span className="min-w-0 flex-1 font-medium">{job.title}</span>
                <LastReport job={job} />
              </div>
              {job.upstream !== null && (
                <p className="mt-1 break-words pl-5.5 text-muted-foreground">
                  Reported by {job.upstream}
                </p>
              )}
              {failing && (
                <p className="mt-1 break-words pl-5.5 text-muted-foreground">
                  {describeJobFailure(job)}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
