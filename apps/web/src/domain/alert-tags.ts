import { describeJobFailure, isJobFailing, listJobs, type ComponentJob } from './jobs'
import type { ComponentItem, ProbeAutoCreateTag, TagItem } from './schema'
import { compareSeverity, CRITICAL_TAG, maxSeverity, type AlertSeverity } from './severity'

export const STATUS_TAG_UP = 'probe.status.up'
export const STATUS_TAG_DEGRADED = 'probe.status.degraded'
export const STATUS_TAG_DOWN = 'probe.status.down'
export const DEFAULT_DOWN_TAGS: ReadonlyArray<string> = [STATUS_TAG_DOWN]

/** Silences the outage of a component, for machines that are off at times. Its other alerts stay. */
export const ALERTS_MUTED_TAG = 'alerts-muted'

/** Node tag of a failing job that names no other tag. */
export const JOB_FAILING_TAG = 'job.failing'

type AlertTagTemplate = ProbeAutoCreateTag & { readonly alertLevel: AlertSeverity }

/** Tags that jobs can name. Every graph with jobs gets them; from then on admins own them. */
export const JOB_TAGS: Readonly<Record<string, AlertTagTemplate>> = {
  [JOB_FAILING_TAG]: {
    name: 'Job failing',
    description: 'A job of this component failed or did not report in time.',
    color: '#f59e0b',
    lineWidth: null,
    lineStyle: null,
    alertLevel: 'warning',
  },
  'backup.failing': {
    name: 'Backup failing',
    description: 'The last backup failed or did not report in time.',
    color: '#f97316',
    lineWidth: null,
    lineStyle: null,
    alertLevel: 'warning',
  },
  'vulnerability.exploited': {
    name: 'Exploited vulnerability',
    description: 'Runs software with a vulnerability that is already used in attacks.',
    color: '#dc2626',
    lineWidth: null,
    lineStyle: null,
    alertLevel: 'critical',
  },
  'vulnerability.likely': {
    name: 'Likely vulnerability',
    description: 'Runs software with a serious vulnerability that is likely to be used in attacks.',
    color: '#d97706',
    lineWidth: null,
    lineStyle: null,
    alertLevel: 'warning',
  },
}

/** Level of a tag that was created without saying one, such as by an older probe or export. */
export function defaultAlertLevel(slug: string): AlertSeverity | null {
  return JOB_TAGS[slug]?.alertLevel ?? (DEFAULT_DOWN_TAGS.includes(slug) ? 'warning' : null)
}

/** They mean something else, so a job must not set them or take them off. */
const RESERVED: ReadonlyArray<string> = [
  STATUS_TAG_UP,
  STATUS_TAG_DEGRADED,
  ...DEFAULT_DOWN_TAGS,
  ALERTS_MUTED_TAG,
  CRITICAL_TAG,
]

/**
 * Slug of the node tag for a failing job: the one its failed report named, else the one
 * set on the job. A missing report says nothing about what the last one found. A tag that
 * cannot be used falls back to {@link JOB_FAILING_TAG}, so that no failure gets lost.
 */
export function jobTagSlug(job: ComponentJob, tags: ReadonlyArray<TagItem>): string {
  const slug = (job.status === 'fail' ? job.lastTag : null) ?? job.tag
  if (slug === null || RESERVED.includes(slug)) return JOB_FAILING_TAG
  const isUsable =
    slug in JOB_TAGS ||
    tags.some((t) => t.scope === 'node' && t.slug === slug && t.computedRule === null)
  return isUsable ? slug : JOB_FAILING_TAG
}

/** A tag with an alert level that a component has now. */
export interface ComponentProblem {
  readonly tag: TagItem
  readonly level: AlertSeverity
  /** What its failing jobs said, or else what the tag means. */
  readonly reason: string
}

/** The most serious first. An outage is left out: it is the status of the component. */
export function listProblems(
  component: Pick<ComponentItem, 'customFields'>,
  tags: ReadonlyArray<TagItem>,
): ReadonlyArray<ComponentProblem> {
  const failing = listJobs(component).filter(isJobFailing)
  return tags
    .flatMap((tag) => {
      if (tag.alertLevel === null || DEFAULT_DOWN_TAGS.includes(tag.slug)) return []
      const reasons = failing
        .filter((job) => jobTagSlug(job, tags) === tag.slug)
        .map((job) => `${job.title}: ${describeJobFailure(job)}`)
      return {
        tag,
        level: tag.alertLevel,
        reason: reasons.join('\n') || tag.description || tag.name,
      }
    })
    .sort((a, b) => compareSeverity(a.level, b.level) || a.tag.name.localeCompare(b.tag.name))
}

export function parseDownTags(raw: string | undefined): ReadonlyArray<string> {
  const tags = raw?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  return tags.length > 0 ? tags : DEFAULT_DOWN_TAGS
}

export interface DownComponentClassification {
  readonly down: ReadonlySet<string>
  readonly muted: ReadonlySet<string>
  /** Components that are down and not muted (spread on the map and trigger alerts). */
  readonly activeDown: ReadonlySet<string>
  readonly critical: ReadonlySet<string>
  readonly outageLevels: ReadonlyMap<string, AlertSeverity>
}

/**
 * Single decision for which components are down and whether their outage is muted.
 * Shared by alerts and map propagation so both always agree.
 */
export function classifyDownComponents(
  components: ReadonlyArray<Pick<ComponentItem, 'id' | 'tagIds'>>,
  tags: ReadonlyArray<Pick<TagItem, 'id' | 'scope' | 'slug' | 'alertLevel'>>,
  downTags: ReadonlySet<string> = new Set(DEFAULT_DOWN_TAGS),
): DownComponentClassification {
  const nodeTagById = new Map(
    tags.filter((t) => t.scope === 'node').map((t) => [t.id, t]),
  )
  const down = new Set<string>()
  const muted = new Set<string>()
  const critical = new Set<string>()
  const outageLevels = new Map<string, AlertSeverity>()
  for (const c of components) {
    for (const tagId of c.tagIds) {
      const tag = nodeTagById.get(tagId)
      if (!tag) continue
      const { slug, alertLevel } = tag
      if (downTags.has(slug)) {
        down.add(c.id)
        if (alertLevel === null) muted.add(c.id)
        else {
          outageLevels.set(
            c.id,
            maxSeverity([alertLevel, outageLevels.get(c.id) ?? 'info']),
          )
        }
      }
      if (slug === ALERTS_MUTED_TAG) muted.add(c.id)
      if (slug === CRITICAL_TAG) critical.add(c.id)
    }
  }
  const activeDown = new Set<string>()
  for (const id of down) {
    if (!muted.has(id)) activeDown.add(id)
  }
  return { down, muted, activeDown, critical, outageLevels }
}
