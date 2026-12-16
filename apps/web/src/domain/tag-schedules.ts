import type { TagScheduleItem, TagSchedulePhase } from './schema'

export interface EvaluatedTagSchedule {
  readonly schedule: TagScheduleItem
  readonly phase: TagSchedulePhase
  /** Positive minutes until `startsAt` when upcoming; null otherwise */
  readonly minutesUntilStart: number | null
  /** Positive minutes until `endsAt` when active; null otherwise */
  readonly minutesUntilEnd: number | null
}

export interface TagScheduleEvaluation {
  readonly nowIso: string
  readonly items: ReadonlyArray<EvaluatedTagSchedule>
  readonly activeTagIdsByComponent: Readonly<
    Record<string, ReadonlyArray<string>>
  >
  readonly activeSchedulesByComponent: Readonly<
    Record<string, ReadonlyArray<EvaluatedTagSchedule>>
  >
  readonly upcomingSchedulesByComponent: Readonly<
    Record<string, ReadonlyArray<EvaluatedTagSchedule>>
  >
}

export function getTagSchedulePhase(
  schedule: TagScheduleItem,
  nowMs: number,
): TagSchedulePhase {
  if (schedule.cancelledAt) return 'cancelled'
  const startMs = Date.parse(schedule.startsAt)
  const endMs = Date.parse(schedule.endsAt)
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 'completed'
  if (nowMs < startMs) return 'upcoming'
  if (nowMs < endMs) return 'active'
  return 'completed'
}

export function evaluateTagSchedules(
  schedules: ReadonlyArray<TagScheduleItem>,
  nowMs: number = Date.now(),
): TagScheduleEvaluation {
  const items: Array<EvaluatedTagSchedule> = []
  const activeTagSetByComp = new Map<string, Set<string>>()
  const activeSchedulesByComponent: Record<
    string,
    Array<EvaluatedTagSchedule>
  > = {}
  const upcomingSchedulesByComponent: Record<
    string,
    Array<EvaluatedTagSchedule>
  > = {}

  for (const schedule of schedules) {
    const phase = getTagSchedulePhase(schedule, nowMs)
    const startMs = Date.parse(schedule.startsAt)
    const endMs = Date.parse(schedule.endsAt)
    const minutesUntilStart =
      phase === 'upcoming' && Number.isFinite(startMs)
        ? Math.max(1, Math.ceil((startMs - nowMs) / 60_000))
        : null
    const minutesUntilEnd =
      phase === 'active' && Number.isFinite(endMs)
        ? Math.max(1, Math.ceil((endMs - nowMs) / 60_000))
        : null

    const evaluated: EvaluatedTagSchedule = {
      schedule,
      phase,
      minutesUntilStart,
      minutesUntilEnd,
    }
    items.push(evaluated)

    if (phase === 'active') {
      const set = activeTagSetByComp.get(schedule.componentId) ?? new Set()
      set.add(schedule.tagId)
      activeTagSetByComp.set(schedule.componentId, set)
      const list = activeSchedulesByComponent[schedule.componentId] ?? []
      list.push(evaluated)
      activeSchedulesByComponent[schedule.componentId] = list
    } else if (phase === 'upcoming') {
      const list = upcomingSchedulesByComponent[schedule.componentId] ?? []
      list.push(evaluated)
      upcomingSchedulesByComponent[schedule.componentId] = list
    }
  }

  for (const list of Object.values(upcomingSchedulesByComponent)) {
    list.sort(
      (a, b) =>
        Date.parse(a.schedule.startsAt) - Date.parse(b.schedule.startsAt),
    )
  }

  const activeTagIdsByComponent: Record<string, ReadonlyArray<string>> = {}
  for (const [compId, set] of activeTagSetByComp.entries()) {
    activeTagIdsByComponent[compId] = Array.from(set)
  }

  return {
    nowIso: new Date(nowMs).toISOString(),
    items,
    activeTagIdsByComponent,
    activeSchedulesByComponent,
    upcomingSchedulesByComponent,
  }
}

export interface ScheduledTagRuleMatch {
  readonly schedule: TagScheduleItem
  readonly minutesUntilStart: number | null
}

/**
 * Checks whether a component satisfies a `scheduled_tag` source rule:
 * - `leadTimeMinutes > 0`: matches an upcoming schedule starting within `leadTimeMinutes`
 * - `leadTimeMinutes === 0` or null/undefined: matches a currently active schedule
 * - `tagSlug === null`: matches any scheduled tag on the component
 */
export function matchScheduledTagRule(params: {
  readonly componentId: string
  readonly tagSlug: string | null
  readonly leadTimeMinutes: number | null | undefined
  readonly tagSlugById: ReadonlyMap<string, string>
  readonly evaluation: TagScheduleEvaluation
}): ScheduledTagRuleMatch | null {
  const { componentId, tagSlug, leadTimeMinutes, tagSlugById, evaluation } =
    params
  const lead =
    typeof leadTimeMinutes === 'number' &&
    Number.isFinite(leadTimeMinutes) &&
    leadTimeMinutes > 0
      ? leadTimeMinutes
      : 0

  if (lead > 0) {
    const upcoming = evaluation.upcomingSchedulesByComponent[componentId] ?? []
    for (const item of upcoming) {
      if (item.minutesUntilStart === null || item.minutesUntilStart > lead) {
        continue
      }
      if (tagSlug) {
        const slug = tagSlugById.get(item.schedule.tagId)
        if (slug !== tagSlug) continue
      }
      return {
        schedule: item.schedule,
        minutesUntilStart: item.minutesUntilStart,
      }
    }
    return null
  }

  const active = evaluation.activeSchedulesByComponent[componentId] ?? []
  for (const item of active) {
    if (tagSlug) {
      const slug = tagSlugById.get(item.schedule.tagId)
      if (slug !== tagSlug) continue
    }
    return {
      schedule: item.schedule,
      minutesUntilStart: 0,
    }
  }
  return null
}

export function formatMinutesCompact(minutes: number): string {
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rem = minutes % 60
  if (hours < 24) return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`
}
