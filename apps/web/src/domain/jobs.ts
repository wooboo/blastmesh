import type { ComponentItem } from './schema'
import { parseSeverity, type AlertSeverity } from './severity'

/** Node tag shown while at least one of the component's jobs is failing. */
export const JOB_FAILING_TAG = 'job.failing'

export type JobStatus = 'ok' | 'fail' | 'overdue'

/**
 * A job that belongs to a component, such as its backup. It is described by the
 * custom fields `checkin.<id>.*` and exists once `checkin.<id>.max_age_minutes` is
 * set. A failing job alerts, but it does not make the component itself down.
 */
export interface ComponentJob {
  readonly id: string
  readonly title: string
  readonly maxAgeMinutes: number
  /** Null until the first check-in. */
  readonly status: JobStatus | null
  readonly lastAt: string | null
  /** When the first check-in started to be expected; set by the server. */
  readonly expectedSince: string | null
  readonly message: string | null
  readonly durationSeconds: number | null
  /**
   * The run this job reports on, as `<component slug>#<job id>`, when one run reports
   * for several components. A failure of that run explains why this job is overdue.
   */
  readonly upstream: string | null
  /** Level of its alert: from the failed report, else set on the job, else a warning. */
  readonly severity: AlertSeverity
}

type WithFields = Pick<ComponentItem, 'customFields'>

const JOB_FIELD = /^checkin\.([a-z0-9_]+)\.([a-z0-9_]+)$/

export function jobField(jobId: string, leaf: string): string {
  return `checkin.${jobId}.${leaf}`
}

/** Whether a custom field describes a job instead of the component itself. */
export function isJobField(key: string): boolean {
  return JOB_FIELD.test(key)
}

export function parsePositiveNumber(raw: unknown): number | null {
  const n = typeof raw === 'string' ? Number(raw) : raw
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null
}

function titleOf(id: string): string {
  const words = id.replaceAll('_', ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function listJobs(component: WithFields): ReadonlyArray<ComponentJob> {
  const f = component.customFields
  const text = (key: string) => {
    const v = f[key]
    return typeof v === 'string' && v.trim() ? v.trim() : null
  }
  return Object.keys(f)
    .sort()
    .flatMap((key): ReadonlyArray<ComponentJob> => {
      const [, id, leaf] = JOB_FIELD.exec(key) ?? []
      const maxAgeMinutes = parsePositiveNumber(f[key])
      if (!id || leaf !== 'max_age_minutes' || maxAgeMinutes === null) return []
      const status = text(jobField(id, 'last_status'))
      const duration = f[jobField(id, 'duration_seconds')]
      return [
        {
          id,
          title: titleOf(id),
          maxAgeMinutes,
          status:
            status === 'ok' || status === 'fail' || status === 'overdue'
              ? status
              : null,
          lastAt: text(jobField(id, 'last_at')),
          expectedSince: text(jobField(id, 'expected_since')),
          message: text(jobField(id, 'message')),
          durationSeconds: typeof duration === 'number' ? duration : null,
          upstream: text(jobField(id, 'upstream')),
          severity:
            (status === 'fail'
              ? parseSeverity(f[jobField(id, 'last_severity')])
              : null) ??
            parseSeverity(f[jobField(id, 'severity')]) ??
            'warning',
        },
      ]
    })
}

export function isJobFailing(job: ComponentJob): boolean {
  return job.status === 'fail' || job.status === 'overdue'
}

export function isJobOverdue(job: ComponentJob, nowMs: number): boolean {
  const since = Date.parse(job.lastAt ?? job.expectedSince ?? '')
  // Not measured yet: the server first notes when it started to wait.
  if (Number.isNaN(since)) return false
  return nowMs - since > job.maxAgeMinutes * 60_000
}

export function describeJobFailure(job: ComponentJob): string {
  if (!isJobFailing(job)) return ''
  return (
    job.message ??
    (job.status === 'overdue'
      ? 'expected check-in did not arrive'
      : 'job reported a failure')
  )
}
