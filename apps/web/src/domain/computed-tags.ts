import type {
  ComponentItem,
  DependencyItem,
  DowntimeEventItem,
  TagComputedRule,
  TagItem,
  TagScheduleItem,
} from './schema'
import {
  evaluateTagSchedules,
  matchScheduledTagRule,
  type TagScheduleEvaluation,
} from './tag-schedules'

export interface ComputedTagTrace {
  readonly tagId: string
  readonly tagName: string
  readonly distance: number
  readonly sourceComponentId: string
  readonly sourceComponentName: string
  readonly isAlert: boolean
  readonly scheduleMinutesUntilStart?: number | null
  readonly scheduleTitle?: string | null
}

export interface ComputedTagsResult {
  readonly nodeTagIdsByComponent: Readonly<
    Record<string, ReadonlyArray<string>>
  >
  readonly nodeTracesByComponent: Readonly<
    Record<string, ReadonlyArray<ComputedTagTrace>>
  >
  readonly depTagIdsByDependency: Readonly<
    Record<string, ReadonlyArray<string>>
  >
}

interface SourceMatch {
  readonly matched: boolean
  readonly scheduleMinutesUntilStart?: number | null
  readonly scheduleTitle?: string | null
}

function matchesSource(
  component: ComponentItem,
  rule: TagComputedRule,
  tagSlugById: ReadonlyMap<string, string>,
  openEventsByComp: ReadonlyMap<string, ReadonlyArray<DowntimeEventItem>>,
  scheduleEval: TagScheduleEvaluation,
): SourceMatch {
  const { source } = rule
  switch (source.kind) {
    case 'active_outage': {
      const evts = openEventsByComp.get(component.id) ?? []
      return {
        matched: evts.some((e) => e.kind === 'outage' && e.status === 'active'),
      }
    }
    case 'planned_downtime': {
      const evts = openEventsByComp.get(component.id) ?? []
      return {
        matched: evts.some(
          (e) => e.kind === 'planned_downtime' && e.status !== 'resolved',
        ),
      }
    }
    case 'node_tag': {
      if (!source.key) return { matched: false }
      const activeScheduledIds =
        scheduleEval.activeTagIdsByComponent[component.id] ?? []
      const hasManual = component.tagIds.some(
        (id) => tagSlugById.get(id) === source.key,
      )
      const hasScheduled = activeScheduledIds.some(
        (id) => tagSlugById.get(id) === source.key,
      )
      return { matched: hasManual || hasScheduled }
    }
    case 'custom_field': {
      if (!source.key) return { matched: false }
      const val = component.customFields[source.key]
      if (val === undefined) return { matched: false }
      if (source.equals === null || source.equals === '') {
        return { matched: true }
      }
      return {
        matched: String(val).toLowerCase() === source.equals.toLowerCase(),
      }
    }
    case 'scheduled_tag': {
      const match = matchScheduledTagRule({
        componentId: component.id,
        tagSlug: source.key,
        leadTimeMinutes: source.leadTimeMinutes,
        tagSlugById,
        evaluation: scheduleEval,
      })
      if (!match) return { matched: false }
      return {
        matched: true,
        scheduleMinutesUntilStart: match.minutesUntilStart,
        scheduleTitle: match.schedule.title,
      }
    }
  }
}

function edgeWeight(
  dep: DependencyItem,
  rule: TagComputedRule,
  tagSlugById: ReadonlyMap<string, string>,
): number | null {
  if (rule.allowedImpacts && rule.allowedImpacts.length > 0) {
    if (!rule.allowedImpacts.includes(dep.impact)) {
      return null
    }
  }

  const depTagSlugs = dep.tagIds
    .map((id) => tagSlugById.get(id))
    .filter((s): s is string => Boolean(s))

  if (rule.allowedDepTagSlugs.length > 0) {
    const allowed = new Set(rule.allowedDepTagSlugs)
    if (!depTagSlugs.some((slug) => allowed.has(slug))) {
      return null
    }
  }

  let matchedWeight: number | null = null
  for (const slug of depTagSlugs) {
    const w = rule.depTagWeights[slug]
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
      matchedWeight = matchedWeight === null ? w : Math.min(matchedWeight, w)
    }
  }
  return matchedWeight ?? 1
}

export function evaluateComputedTags(params: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly tagSchedules?: ReadonlyArray<TagScheduleItem>
  readonly nowMs?: number
}): ComputedTagsResult {
  const { components, dependencies, events, tags } = params
  const scheduleEval = evaluateTagSchedules(
    params.tagSchedules ?? [],
    params.nowMs ?? Date.now(),
  )

  const nodeTagIds: Record<string, Array<string>> = {}
  const nodeTraces: Record<string, Array<ComputedTagTrace>> = {}
  const depTagIds: Record<string, Array<string>> = {}

  for (const c of components) {
    nodeTagIds[c.id] = []
    nodeTraces[c.id] = []
  }
  for (const d of dependencies) {
    depTagIds[d.id] = []
  }

  const computedTags = tags.filter((t) => t.computedRule !== null)
  if (computedTags.length === 0) {
    return {
      nodeTagIdsByComponent: nodeTagIds,
      nodeTracesByComponent: nodeTraces,
      depTagIdsByDependency: depTagIds,
    }
  }

  const compById = new Map(components.map((c) => [c.id, c]))
  const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
  const openEventsByComp = new Map<string, Array<DowntimeEventItem>>()
  for (const evt of events) {
    if (evt.status === 'resolved') continue
    const list = openEventsByComp.get(evt.componentId) ?? []
    list.push(evt)
    openEventsByComp.set(evt.componentId, list)
  }

  for (const tag of computedTags) {
    const rule = tag.computedRule!

    const adj = new Map<
      string,
      Array<{ readonly to: string; readonly depId: string; readonly weight: number }>
    >()
    for (const dep of dependencies) {
      const weight = edgeWeight(dep, rule, tagSlugById)
      if (weight === null) continue
      const from = rule.direction === 'downstream' ? dep.sourceId : dep.targetId
      const to = rule.direction === 'downstream' ? dep.targetId : dep.sourceId
      const list = adj.get(from) ?? []
      list.push({ to, depId: dep.id, weight })
      adj.set(from, list)
    }

    const best = new Map<
      string,
      {
        readonly dist: number
        readonly sourceId: string
        readonly scheduleMinutesUntilStart?: number | null
        readonly scheduleTitle?: string | null
      }
    >()
    const queue: Array<{ readonly id: string; readonly dist: number }> = []

    for (const comp of components) {
      const match = matchesSource(
        comp,
        rule,
        tagSlugById,
        openEventsByComp,
        scheduleEval,
      )
      if (match.matched) {
        best.set(comp.id, {
          dist: 0,
          sourceId: comp.id,
          scheduleMinutesUntilStart: match.scheduleMinutesUntilStart,
          scheduleTitle: match.scheduleTitle,
        })
        queue.push({ id: comp.id, dist: 0 })
      }
    }

    const matchedEdgeIds = new Set<string>()

    while (queue.length > 0) {
      let minIdx = 0
      for (let i = 1; i < queue.length; i++) {
        if (queue[i]!.dist < queue[minIdx]!.dist) minIdx = i
      }
      const current = queue.splice(minIdx, 1)[0]!
      const currentEntry = best.get(current.id)
      if (!currentEntry || current.dist > currentEntry.dist) continue
      if (current.dist >= rule.maxDistance) continue

      for (const edge of adj.get(current.id) ?? []) {
        const nextDist = Math.round((current.dist + edge.weight) * 100) / 100
        if (nextDist > rule.maxDistance) continue

        if (
          tag.scope === 'dependency' &&
          nextDist >= rule.minDistance &&
          nextDist <= rule.maxDistance
        ) {
          matchedEdgeIds.add(edge.depId)
        }

        const existing = best.get(edge.to)
        if (!existing || nextDist < existing.dist) {
          best.set(edge.to, {
            dist: nextDist,
            sourceId: currentEntry.sourceId,
            scheduleMinutesUntilStart: currentEntry.scheduleMinutesUntilStart,
            scheduleTitle: currentEntry.scheduleTitle,
          })
          queue.push({ id: edge.to, dist: nextDist })
        }
      }
    }

    if (tag.scope === 'node') {
      for (const comp of components) {
        const hit = best.get(comp.id)
        if (!hit) continue
        if (hit.dist < rule.minDistance || hit.dist > rule.maxDistance) continue
        nodeTagIds[comp.id]!.push(tag.id)
        nodeTraces[comp.id]!.push({
          tagId: tag.id,
          tagName: tag.name,
          distance: hit.dist,
          sourceComponentId: hit.sourceId,
          sourceComponentName:
            compById.get(hit.sourceId)?.name ?? hit.sourceId,
          isAlert: rule.flagAsAlert,
          scheduleMinutesUntilStart: hit.scheduleMinutesUntilStart,
          scheduleTitle: hit.scheduleTitle,
        })
      }
    } else {
      for (const depId of matchedEdgeIds) {
        depTagIds[depId]?.push(tag.id)
      }
    }
  }

  return {
    nodeTagIdsByComponent: nodeTagIds,
    nodeTracesByComponent: nodeTraces,
    depTagIdsByDependency: depTagIds,
  }
}
