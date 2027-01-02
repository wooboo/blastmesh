import type { ComputedTagsResult } from './computed-tags'
import type {
  ComponentItem,
  DependencyItem,
  DowntimeEventItem,
  TagItem,
  TagScheduleItem,
} from './schema'
import {
  ALERTS_MUTED_TAG,
  DEFAULT_DOWN_TAGS,
  defaultAlertLevel,
  jobTagSlug,
} from './alert-tags'
import { impactLinksIncident, impactSuppressesOutage } from './impact'
import {
  describeJobFailure,
  isJobFailing,
  listJobs,
  parsePositiveNumber,
  type ComponentJob,
} from './jobs'
import { CRITICAL_TAG, maxSeverity, type AlertSeverity } from './severity'
import { getTagSchedulePhase, type TagScheduleEvaluation } from './tag-schedules'

/** Alert key of the synthetic "the probe stopped reporting" alert. */
export const PROBE_SILENT_KEY = 'system:probe'

export type AlertPhase = 'pending' | 'firing' | 'suppressed'

/**
 * Persisted per alert key: a component id, `<component id>#<job id>`,
 * `<component id>@<tag slug>` or a `system:*` key.
 * Healthy keys have no row.
 */
export interface AlertState {
  readonly key: string
  readonly name: string
  readonly phase: AlertPhase
  readonly severity: AlertSeverity
  readonly reason: string
  /** When the component went down. */
  readonly since: string
  /** Start of the grace period; restarts when an upstream cause goes away. */
  readonly graceSince: string
  readonly firedAt: string | null
  /** Set while a firing key looks healthy but has not been stable long enough. */
  readonly recoveringSince: string | null
  /** Name of the upstream component (or maintenance window) that silences this key. */
  readonly suppressedBy: string | null
  readonly incidentId: string | null
  /** Down with no down component upstream of it in its incident. */
  readonly root: boolean
}

export interface AlertComponent {
  readonly key: string
  readonly name: string
  readonly ownerGroup: string | null
}

/** A cause as a recipient was told about it. */
export interface ToldCause extends AlertComponent {
  /** Missing in incidents from before levels existed. */
  readonly severity?: AlertSeverity
}

/** What one recipient already knows about an incident. */
export interface IncidentTold {
  readonly recipientId: string
  readonly causes: ReadonlyArray<ToldCause>
  /** Keys of the recipient's own components reported to them as affected. */
  readonly affected: ReadonlyArray<string>
  readonly lastNotifiedAt: string
  /** Set while an update is held back to collect more changes. */
  readonly updateDueAt: string | null
}

/** Down components connected through dependencies. Members point here by `incidentId`. */
export interface IncidentState {
  readonly id: string
  readonly startedAt: string
  readonly told: ReadonlyArray<IncidentTold>
}

export interface AlertTiming {
  readonly graceMs: number
  readonly recoveryMs: number
  readonly reminderMs: number
  readonly probeStaleMs: number
  /** How long an update about late joiners waits for more of them. */
  readonly updateMs: number
}

export const DEFAULT_ALERT_TIMING: AlertTiming = {
  graceMs: 180_000,
  recoveryMs: 60_000,
  reminderMs: 24 * 3_600_000,
  probeStaleMs: 600_000,
  updateMs: 180_000,
}

/** All components, so that a component on several graphs alerts once. */
export interface AlertMesh {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tagSchedules: ReadonlyArray<TagScheduleItem>
  readonly computedTags: Pick<ComputedTagsResult, 'nodeTagIdsByComponent'>
  readonly tagScheduleEval: Pick<TagScheduleEvaluation, 'activeTagIdsByComponent'>
}

/** A component that is down on its own account, not because of a hard upstream. */
export interface IncidentCause extends AlertComponent {
  readonly severity: AlertSeverity
  readonly reason: string
  readonly since: string
  readonly root: boolean
  /** Hard downstream components that are down as well. */
  readonly downWithIt: ReadonlyArray<AlertComponent>
  /** Hard downstream components that still look healthy. */
  readonly affected: ReadonlyArray<AlertComponent>
}

export interface OpenIncident {
  readonly state: IncidentState
  /** Root causes first. Empty while the remaining members wait out a new grace period. */
  readonly causes: ReadonlyArray<IncidentCause>
}

export interface AlertEvaluation {
  readonly states: ReadonlyArray<AlertState>
  readonly open: ReadonlyArray<OpenIncident>
  /** Incidents with no members left. */
  readonly closed: ReadonlyArray<IncidentState>
  /** Every key that takes part in alerting now; muted outages and deleted components are absent. */
  readonly observedKeys: ReadonlySet<string>
}

interface Observation extends AlertComponent {
  /** Position used to break ties, so results do not depend on input order. */
  readonly order: string
  readonly down: boolean
  readonly severity: AlertSeverity
  readonly reason: string
  readonly maintenance: string | null
  readonly suppressor: { readonly key: string; readonly name: string } | null
  /** Everything downstream over hard edges. */
  readonly hardDownstream: ReadonlySet<string>
  /** Direct targets of partial and performance edges. */
  readonly softTargets: ReadonlyArray<string>
  readonly downWithIt: ReadonlyArray<AlertComponent>
  readonly affected: ReadonlyArray<AlertComponent>
}

function hasProbeTarget(component: ComponentItem): boolean {
  if (getCheckinMaxAgeMinutes(component) !== null) return false
  const f = component.customFields
  return ['probe.http.url', 'probe.tcp.address', 'probe.icmp.host'].some(
    (k) => typeof f[k] === 'string' && String(f[k]).trim() !== '',
  )
}

/** Deadline in minutes, or null when the component does not expect check-ins. */
export function getCheckinMaxAgeMinutes(
  component: Pick<ComponentItem, 'customFields'>,
): number | null {
  return parsePositiveNumber(component.customFields['checkin.max_age_minutes'])
}

/** A component that never checked in is measured from its creation. */
export function isCheckinOverdue(
  component: Pick<ComponentItem, 'customFields' | 'createdAt'>,
  nowMs: number,
): boolean {
  const maxAge = getCheckinMaxAgeMinutes(component)
  if (maxAge === null) return false
  const raw = component.customFields['checkin.last_at']
  const lastMs = Date.parse(typeof raw === 'string' ? raw : component.createdAt)
  if (Number.isNaN(lastMs)) return true
  return nowMs - lastMs > maxAge * 60_000
}

export function describeReason(component: ComponentItem): string {
  const f = component.customFields
  if (getCheckinMaxAgeMinutes(component) !== null) {
    const msg = f['checkin.message']
    if (typeof msg === 'string' && msg.trim()) return msg.trim()
    return f['checkin.last_status'] === 'overdue'
      ? 'expected check-in did not arrive'
      : 'job reported a failure'
  }
  const err = f['probe.result.error']
  if (typeof err === 'string' && err.trim()) return err.trim()
  const http = f['probe.result.http_status']
  if (typeof http === 'number') return `HTTP ${http}`
  return 'probe reports it down'
}

function isMaintenanceSlug(slug: string): boolean {
  return /downtime|maintenance/.test(slug)
}

type DownMesh = Pick<
  AlertMesh,
  'components' | 'dependencies' | 'tags' | 'events' | 'tagSchedules'
>

function classifyDown(
  components: ReadonlyArray<ComponentItem>,
  tags: ReadonlyArray<TagItem>,
  downTags: ReadonlySet<string>,
) {
  const nodeTagById = new Map(tags.filter((t) => t.scope === 'node').map((t) => [t.id, t]))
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
        else outageLevels.set(c.id, maxSeverity([alertLevel, outageLevels.get(c.id) ?? 'info']))
      }
      if (slug === ALERTS_MUTED_TAG) muted.add(c.id)
      if (slug === CRITICAL_TAG) critical.add(c.id)
    }
  }
  return { down, muted, critical, outageLevels }
}

function hardDownstream(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const children = new Map<string, Array<string>>()
  for (const dep of dependencies) {
    if (impactSuppressesOutage(dep.impact)) {
      children.set(dep.sourceId, [...(children.get(dep.sourceId) ?? []), dep.targetId])
    }
  }
  return new Map(components.map((c) => [c.id, reachable(c.id, children)]))
}

/** Reason a component is under maintenance (own window or hard upstream's), or null. */
function findMaintenance(
  mesh: Pick<AlertMesh, 'components' | 'events' | 'tags' | 'tagSchedules'>,
  downstream: ReadonlyMap<string, ReadonlySet<string>>,
  nowMs: number,
): (id: string) => string | null {
  const tagSlugById = new Map(mesh.tags.map((t) => [t.id, t.slug]))
  const byId = new Map(mesh.components.map((c) => [c.id, c]))
  const own = new Map<string, string>()
  for (const evt of mesh.events) {
    if (evt.kind !== 'planned_downtime' || evt.status === 'resolved') continue
    const start = Date.parse(evt.startsAt)
    const end = evt.endsAt ? Date.parse(evt.endsAt) : Infinity
    if (nowMs >= start && nowMs < end) own.set(evt.componentId, evt.title)
  }
  for (const schedule of mesh.tagSchedules) {
    if (getTagSchedulePhase(schedule, nowMs) !== 'active') continue
    const slug = tagSlugById.get(schedule.tagId)
    if (slug && isMaintenanceSlug(slug)) own.set(schedule.componentId, schedule.title)
  }
  return (id) => {
    const title = own.get(id)
    if (title !== undefined) return `maintenance: ${title}`
    for (const [mId, mTitle] of own) {
      if (downstream.get(mId)?.has(id)) {
        return `maintenance: ${mTitle} (${byId.get(mId)?.name ?? mId})`
      }
    }
    return null
  }
}

/** Unmuted down components not covered by active maintenance; shared with map propagation. */
export function findActiveDownComponentIds(
  mesh: DownMesh,
  downTags: ReadonlyArray<string> = DEFAULT_DOWN_TAGS,
  nowMs: number = Date.now(),
): ReadonlyArray<string> {
  const { down, muted } = classifyDown(mesh.components, mesh.tags, new Set(downTags))
  const activeDown = [...down].filter((id) => !muted.has(id))
  if (activeDown.length === 0) return []
  const findMaintenanceFor = findMaintenance(
    mesh,
    hardDownstream(mesh.components, mesh.dependencies),
    nowMs,
  )
  return activeDown.filter((id) => findMaintenanceFor(id) === null)
}

function reachable(
  start: string,
  adjacency: ReadonlyMap<string, ReadonlyArray<string>>,
): ReadonlySet<string> {
  const seen = new Set<string>()
  const queue = [start]
  while (queue.length > 0) {
    for (const next of adjacency.get(queue.shift()!) ?? []) {
      if (seen.has(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  return seen
}

function observeMesh(
  mesh: AlertMesh,
  downTags: ReadonlySet<string>,
  nowMs: number,
): ReadonlyArray<Observation> {
  const nodeTags = mesh.tags.filter((t) => t.scope === 'node')
  const byId = new Map(mesh.components.map((c) => [c.id, c]))
  const { down, muted, critical, outageLevels } = classifyDown(
    mesh.components,
    mesh.tags,
    downTags,
  )
  const downstream = hardDownstream(mesh.components, mesh.dependencies)
  const softTargets = new Map<string, Array<string>>()
  for (const dep of mesh.dependencies) {
    if (impactLinksIncident(dep.impact) && !impactSuppressesOutage(dep.impact)) {
      softTargets.set(dep.sourceId, [...(softTargets.get(dep.sourceId) ?? []), dep.targetId])
    }
  }
  const reaches = (from: string, to: string) =>
    downstream.get(from)?.has(to) ?? false
  const order = (id: string) => byId.get(id)?.slug ?? id
  const findMaintenanceFor = findMaintenance(mesh, downstream, nowMs)

  const findSuppressor = (id: string) => {
    // Inside a dependency cycle only the first component by slug stays the cause,
    // otherwise its members would silence each other.
    const causes = [...down].filter(
      (a) =>
        a !== id &&
        !muted.has(a) &&
        reaches(a, id) &&
        (!reaches(id, a) || order(a) < order(id)),
    )
    if (causes.length === 0) return null
    const key =
      causes.find((a) => !causes.some((b) => b !== a && reaches(b, a))) ??
      causes.sort((a, b) => order(a).localeCompare(order(b)))[0]!
    return { key, name: byId.get(key)?.name ?? key }
  }

  const listDownstream = (id: string, wantDown: boolean) =>
    [...(downstream.get(id) ?? [])]
      .filter((x) => x !== id && !muted.has(x) && down.has(x) === wantDown)
      .sort((a, b) => order(a).localeCompare(order(b)))
      .flatMap((x) => {
        const c = byId.get(x)
        return c ? [{ key: c.id, name: c.name, ownerGroup: c.ownerGroup }] : []
      })

  const jobsByRef = new Map<
    string,
    { readonly component: ComponentItem; readonly job: ComponentJob }
  >(
    mesh.components.flatMap((c) =>
      listJobs(c).map((job) => [`${c.slug}#${job.id}`, { component: c, job }] as const),
    ),
  )
  const jobKeys = new Map<string, Array<string>>()
  const jobsBelow = new Map<string, Array<string>>()
  for (const { component, job } of jobsByRef.values()) {
    const key = `${component.id}#${job.id}`
    jobKeys.set(component.id, [...(jobKeys.get(component.id) ?? []), key])
    const upstream = job.upstream && jobsByRef.get(job.upstream)
    if (upstream) {
      const upstreamKey = `${upstream.component.id}#${upstream.job.id}`
      jobsBelow.set(upstreamKey, [...(jobsBelow.get(upstreamKey) ?? []), key])
    }
  }

  const jobLevel = (job: ComponentJob): AlertSeverity | null => {
    const slug = jobTagSlug(job, nodeTags)
    const tag = nodeTags.find((t) => t.slug === slug)
    return tag ? tag.alertLevel : defaultAlertLevel(slug)
  }

  /**
   * The failing run that explains why a job is overdue. A reported failure is the
   * job's own news, so nothing explains it.
   */
  const findFailingRun = (ref: string, job: ComponentJob) => {
    if (job.status !== 'overdue') return null
    const seen = new Set([ref])
    let next = job.upstream
    let found: { readonly key: string; readonly name: string } | null = null
    while (next !== null) {
      // Jobs that name each other must not silence each other.
      if (seen.has(next)) return null
      seen.add(next)
      const run = jobsByRef.get(next)
      if (!run) break
      // A run that nobody hears about explains nothing.
      if (isJobFailing(run.job) && jobLevel(run.job) !== null) {
        found = {
          key: `${run.component.id}#${run.job.id}`,
          name: `${run.job.title} (${run.component.name})`,
        }
      }
      next = run.job.upstream
    }
    return found
  }

  return mesh.components.flatMap((c): ReadonlyArray<Observation> => {
    const isDown = down.has(c.id)
    const below = downstream.get(c.id) ?? new Set<string>()
    const own: Observation = {
      key: c.id,
      name: c.name,
      ownerGroup: c.ownerGroup,
      order: c.slug,
      down: isDown,
      // An outage is as serious as the most serious component it takes down.
      severity: [c.id, ...below].some((id) => critical.has(id) && down.has(id))
        ? 'critical'
        : (outageLevels.get(c.id) ?? 'warning'),
      reason: isDown ? describeReason(c) : '',
      maintenance: findMaintenanceFor(c.id),
      suppressor: isDown ? findSuppressor(c.id) : null,
      hardDownstream: new Set([
        ...below,
        ...[c.id, ...below].flatMap((id) => jobKeys.get(id) ?? []),
      ]),
      softTargets: softTargets.get(c.id) ?? [],
      downWithIt: isDown ? listDownstream(c.id, true) : [],
      affected: isDown ? listDownstream(c.id, false) : [],
    }
    // A job sits below its component: an outage of the component explains it.
    const jobs = listJobs(c).flatMap((job): ReadonlyArray<Observation> => {
      const failing = isJobFailing(job)
      const severity = jobLevel(job)
      if (severity === null) return []
      // Nobody hears that a muted component is down, so its outage explains only
      // the jobs that could not run, not a failure one has reported.
      const explained = isDown && (!muted.has(c.id) || job.status === 'overdue')
      const observation: Observation = {
        key: `${c.id}#${job.id}`,
        name: `${job.title} (${c.name})`,
        ownerGroup: c.ownerGroup,
        order: `${c.slug}#${job.id}`,
        down: failing,
        severity,
        reason: describeJobFailure(job),
        maintenance: own.maintenance,
        suppressor: failing
          ? (findSuppressor(c.id) ??
            (explained ? { key: c.id, name: c.name } : null) ??
            findFailingRun(`${c.slug}#${job.id}`, job))
          : null,
        hardDownstream: reachable(`${c.id}#${job.id}`, jobsBelow),
        softTargets: [],
        downWithIt: [],
        affected: [],
      }
      return [observation]
    })
    // Any other tag with a level: given by hand, by a schedule or by a rule. Those the
    // component does not have are observed too, so that a removed tag counts as recovered.
    const jobTags = new Set(
      listJobs(c)
        .filter(isJobFailing)
        .map((job) => jobTagSlug(job, nodeTags)),
    )
    const activeTagIds = new Set([
      ...c.tagIds,
      ...(mesh.tagScheduleEval.activeTagIdsByComponent[c.id] ?? []),
      ...(mesh.computedTags.nodeTagIdsByComponent[c.id] ?? []),
    ])
    const tagged = nodeTags.flatMap((tag): ReadonlyArray<Observation> => {
      if (tag.alertLevel === null || downTags.has(tag.slug)) return []
      const active = activeTagIds.has(tag.id) && !jobTags.has(tag.slug)
      return [
        {
          key: `${c.id}@${tag.slug}`,
          name: `${tag.name} (${c.name})`,
          ownerGroup: c.ownerGroup,
          order: `${c.slug}@${tag.slug}`,
          down: active,
          severity: tag.alertLevel,
          reason: active ? tag.description || `has the tag ${tag.name}` : '',
          maintenance: own.maintenance,
          suppressor: active
            ? (findSuppressor(c.id) ??
              (isDown && !muted.has(c.id) ? { key: c.id, name: c.name } : null))
            : null,
          hardDownstream: new Set(),
          softTargets: [],
          downWithIt: [],
          affected: [],
        },
      ]
    })
    return [...(muted.has(c.id) ? [] : [own]), ...jobs, ...tagged]
  })
}

function observeProbe(
  mesh: AlertMesh,
  staleMs: number,
  nowMs: number,
): Observation | null {
  const probed = mesh.components.filter(hasProbeTarget)
  if (probed.length === 0) return null
  let newest = -Infinity
  for (const c of probed) {
    const raw = c.customFields['probe.result.checked_at']
    const at = Date.parse(typeof raw === 'string' ? raw : c.createdAt)
    if (!Number.isNaN(at)) newest = Math.max(newest, at)
  }
  const isDown = nowMs - newest > staleMs
  return {
    key: PROBE_SILENT_KEY,
    name: 'BlastMesh probe',
    ownerGroup: null,
    order: PROBE_SILENT_KEY,
    down: isDown,
    severity: 'critical',
    reason: isDown
      ? 'the probe stopped reporting, so component statuses are out of date'
      : '',
    maintenance: null,
    suppressor: null,
    hardDownstream: new Set(),
    softTargets: [],
    downWithIt: [],
    affected: [],
  }
}

/** Next state of one component, or null when it is healthy or has recovered. */
function stepComponent(
  obs: Observation,
  prev: AlertState | undefined,
  nowMs: number,
  timing: AlertTiming,
): AlertState | null {
  const nowIso = new Date(nowMs).toISOString()
  const elapsed = (iso: string) => nowMs - Date.parse(iso)
  const suppressedBy = obs.maintenance ?? obs.suppressor?.name ?? null

  if (!obs.down) {
    if (prev?.phase !== 'firing') return null
    const recoveringSince = prev.recoveringSince ?? nowIso
    return elapsed(recoveringSince) >= timing.recoveryMs
      ? null
      : { ...prev, name: obs.name, recoveringSince, suppressedBy }
  }

  if (prev?.phase === 'firing') {
    return {
      ...prev,
      name: obs.name,
      severity: obs.severity,
      reason: obs.reason,
      recoveringSince: null,
      suppressedBy,
    }
  }

  const base = {
    key: obs.key,
    name: obs.name,
    severity: obs.severity,
    reason: obs.reason,
    since: prev?.since ?? nowIso,
    recoveringSince: null,
    suppressedBy,
    // Planned work must not hold an incident open; an upstream cause may.
    incidentId: obs.maintenance === null ? (prev?.incidentId ?? null) : null,
    root: false,
  }
  if (suppressedBy !== null) {
    return { ...base, phase: 'suppressed', graceSince: nowIso, firedAt: null }
  }
  const graceSince = prev?.phase === 'pending' ? prev.graceSince : nowIso
  const fires = elapsed(graceSince) >= timing.graceMs
  return {
    ...base,
    phase: fires ? 'firing' : 'pending',
    graceSince,
    firedAt: fires ? nowIso : null,
  }
}

function mergeTold(
  incidents: ReadonlyArray<IncidentState>,
): ReadonlyArray<IncidentTold> {
  const byRecipient = new Map<string, IncidentTold>()
  for (const told of incidents.flatMap((i) => i.told)) {
    const other = byRecipient.get(told.recipientId)
    if (!other) {
      byRecipient.set(told.recipientId, told)
      continue
    }
    const causes = new Map(
      [...other.causes, ...told.causes].map((c) => [c.key, c]),
    )
    const due = [other.updateDueAt, told.updateDueAt].filter((d) => d !== null)
    byRecipient.set(told.recipientId, {
      recipientId: told.recipientId,
      causes: [...causes.values()],
      affected: [...new Set([...other.affected, ...told.affected])],
      lastNotifiedAt: [other.lastNotifiedAt, told.lastNotifiedAt].sort()[1]!,
      updateDueAt: due.sort()[0] ?? null,
    })
  }
  return [...byRecipient.values()]
}

/**
 * One step of the alert state machine. Each component goes
 * (healthy) -> pending -> firing -> (healthy), or `suppressed` while an upstream
 * cause or a maintenance window explains the outage. Firing components then form
 * incidents. Pure: who gets told what is decided in `alert-routing.ts`, and the
 * caller must save the result together with the messages.
 *
 * Two down components are linked by a direct hard, partial or performance edge, or by a
 * path of hard edges through healthy components. Membership is sticky: an incident
 * stays whole when the component that linked it recovers.
 */
export function evaluateAlerts(params: {
  readonly mesh: AlertMesh
  readonly previous: ReadonlyArray<AlertState>
  readonly incidents: ReadonlyArray<IncidentState>
  readonly nowMs: number
  readonly timing?: AlertTiming
  readonly downTags?: ReadonlyArray<string>
  readonly newId?: () => string
}): AlertEvaluation {
  const { mesh, nowMs } = params
  const timing = params.timing ?? DEFAULT_ALERT_TIMING
  const newId = params.newId ?? (() => `inc-${crypto.randomUUID()}`)
  const downTags = new Set<string>(params.downTags ?? DEFAULT_DOWN_TAGS)

  const observations = [...observeMesh(mesh, downTags, nowMs)]
  const probe = observeProbe(mesh, timing.probeStaleMs, nowMs)
  if (probe) observations.push(probe)

  const prevByKey = new Map(params.previous.map((s) => [s.key, s]))
  const obsByKey = new Map(observations.map((o) => [o.key, o]))
  const stateByKey = new Map<string, AlertState>()
  // Keys without an observation (deleted or muted components) are dropped silently.
  for (const obs of observations) {
    const next = stepComponent(obs, prevByKey.get(obs.key), nowMs, timing)
    if (next) stateByKey.set(obs.key, next)
  }

  // Only outages that outlasted the grace period may link others: a blip must not
  // join two incidents for good.
  const links = (s: AlertState): boolean => {
    const obs = obsByKey.get(s.key)!
    if (!obs.down || obs.maintenance !== null) return false
    return (
      s.phase === 'firing' ||
      (s.phase === 'suppressed' && nowMs - Date.parse(s.since) >= timing.graceMs)
    )
  }
  const linking = new Set(
    [...stateByKey.values()].filter(links).map((s) => s.key),
  )
  const targets = new Map<string, ReadonlyArray<string>>(
    [...linking].map((key) => {
      const obs = obsByKey.get(key)!
      return [
        key,
        [...obs.hardDownstream, ...obs.softTargets].filter(
          (t) => t !== key && linking.has(t),
        ),
      ]
    }),
  )

  const parent = new Map<string, string>()
  const find = (x: string): string => {
    const p = parent.get(x) ?? x
    if (p === x) return x
    const root = find(p)
    parent.set(x, root)
    return root
  }
  const union = (a: string, b: string) => parent.set(find(a), find(b))
  for (const [from, list] of targets) for (const to of list) union(from, to)
  for (const s of stateByKey.values()) {
    if (s.incidentId !== null) union(s.key, `incident:${s.incidentId}`)
    const suppressor = obsByKey.get(s.key)!.suppressor
    if (
      suppressor &&
      s.suppressedBy === suppressor.name &&
      stateByKey.get(suppressor.key)?.phase === 'firing'
    ) {
      union(s.key, suppressor.key)
    }
  }

  const groups = new Map<string, Array<AlertState>>()
  for (const s of stateByKey.values()) {
    const root = find(s.key)
    groups.set(root, [...(groups.get(root) ?? []), s])
  }

  const upstreamOf = new Map(
    [...linking].map((key) => [key, reachable(key, targets)]),
  )
  const isAbove = (a: Observation, b: Observation) =>
    a.key !== b.key &&
    (upstreamOf.get(a.key)?.has(b.key) ?? false) &&
    (!(upstreamOf.get(b.key)?.has(a.key) ?? false) || a.order < b.order)

  const states: Array<AlertState> = []
  const open: Array<OpenIncident> = []
  const survivors = new Set<string>()

  for (const members of groups.values()) {
    const previousIncidents = params.incidents
      .filter((i) => members.some((m) => m.incidentId === i.id))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    const isIncident =
      previousIncidents.length > 0 || members.some((m) => m.phase === 'firing')
    if (!isIncident) {
      states.push(...members.map((m) => ({ ...m, incidentId: null, root: false })))
      continue
    }

    const incident: IncidentState = {
      id: previousIncidents[0]?.id ?? newId(),
      startedAt: [
        ...previousIncidents.map((i) => i.startedAt),
        ...members.map((m) => m.since),
      ].sort()[0]!,
      told: mergeTold(previousIncidents),
    }
    for (const i of previousIncidents) survivors.add(i.id)

    const own = members.flatMap((m) => {
      const obs = obsByKey.get(m.key)!
      const isCause =
        m.phase === 'firing' && obs.down && m.suppressedBy === null
      return isCause ? [{ state: m, obs }] : []
    })
    const causes = own
      .map(
        ({ state, obs }): IncidentCause & { readonly order: string } => ({
          key: obs.key,
          name: obs.name,
          ownerGroup: obs.ownerGroup,
          severity: obs.severity,
          reason: obs.reason,
          since: state.since,
          root: !own.some((other) => isAbove(other.obs, obs)),
          downWithIt: obs.downWithIt,
          affected: obs.affected,
          order: obs.order,
        }),
      )
      .sort(
        (a, b) =>
          Number(b.root) - Number(a.root) || a.order.localeCompare(b.order),
      )
      .map(({ order: _order, ...cause }) => cause)
    const roots = new Set(causes.filter((c) => c.root).map((c) => c.key))
    states.push(
      ...members.map((m) => ({
        ...m,
        incidentId: incident.id,
        root: roots.has(m.key),
      })),
    )
    open.push({ state: incident, causes })
  }

  return {
    states,
    open: open.sort((a, b) => a.state.startedAt.localeCompare(b.state.startedAt)),
    closed: params.incidents.filter((i) => !survivors.has(i.id)),
    observedKeys: new Set(obsByKey.keys()),
  }
}
