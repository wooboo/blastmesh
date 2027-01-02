import type {
  ComponentItem,
  ComputedFieldRule,
  CustomFieldDef,
  DependencyItem,
  DowntimeEventItem,
  TagItem,
  TagScheduleItem,
} from './schema'
import {
  evaluateTagSchedules,
  matchScheduledTagRule,
  type TagScheduleEvaluation,
} from './tag-schedules'

export interface ComputedFieldTrace {
  readonly fieldKey: string
  readonly fieldLabel: string
  readonly value: string | number
  readonly distance: number | null
  readonly sourceComponentId: string | null
  readonly sourceComponentName: string | null
  readonly pathIds: ReadonlyArray<string>
  readonly isAlert: boolean
}

export type ComputedFieldsByComponent = Readonly<
  Record<string, Readonly<Record<string, ComputedFieldTrace>>>
>

function matchesRuleSource(
  component: ComponentItem,
  rule: ComputedFieldRule,
  tagSlugById: ReadonlyMap<string, string>,
  openEventsByComp: ReadonlyMap<string, ReadonlyArray<DowntimeEventItem>>,
  scheduleEval: TagScheduleEvaluation,
): boolean {
  const { source } = rule
  switch (source.kind) {
    case 'active_outage': {
      const evts = openEventsByComp.get(component.id) ?? []
      return evts.some((e) => e.kind === 'outage' && e.status === 'active')
    }
    case 'planned_downtime': {
      const evts = openEventsByComp.get(component.id) ?? []
      return evts.some(
        (e) => e.kind === 'planned_downtime' && e.status !== 'resolved',
      )
    }
    case 'node_tag': {
      if (!source.key) return false
      const activeScheduledIds =
        scheduleEval.activeTagIdsByComponent[component.id] ?? []
      return (
        component.tagIds.some((id) => tagSlugById.get(id) === source.key) ||
        activeScheduledIds.some((id) => tagSlugById.get(id) === source.key)
      )
    }
    case 'custom_field': {
      if (!source.key) return false
      const val = component.customFields[source.key]
      if (val === undefined) return false
      if (source.equals === null || source.equals === '') return true
      return String(val).toLowerCase() === source.equals.toLowerCase()
    }
    case 'scheduled_tag': {
      return (
        matchScheduledTagRule({
          componentId: component.id,
          tagSlug: source.key,
          leadTimeMinutes: source.leadTimeMinutes,
          tagSlugById,
          evaluation: scheduleEval,
        }) !== null
      )
    }
  }
}

function edgeWeightForRule(
  dep: DependencyItem,
  rule: ComputedFieldRule,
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

  // If weights are configured on tags, pick the lowest valid weight among the
  // edge's tags (or fallback to 1 when none of its tags specify a custom weight).
  let matchedWeight: number | null = null
  for (const slug of depTagSlugs) {
    const w = rule.depTagWeights[slug]
    if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
      matchedWeight =
        matchedWeight === null ? w : Math.min(matchedWeight, w)
    }
  }
  return matchedWeight ?? 1
}

export function evaluateComputedFields(params: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly tagSchedules?: ReadonlyArray<TagScheduleItem>
  readonly nowMs?: number
}): ComputedFieldsByComponent {
  const { components, dependencies, events, tags, customFields } = params
  const scheduleEval = evaluateTagSchedules(
    params.tagSchedules ?? [],
    params.nowMs ?? Date.now(),
  )
  const computedDefs = customFields.filter(
    (f) => f.scope === 'node' && f.computedRule !== null,
  )

  const out: Record<string, Record<string, ComputedFieldTrace>> = {}
  for (const c of components) {
    out[c.id] = {}
  }

  if (computedDefs.length === 0) return out

  const compById = new Map(components.map((c) => [c.id, c]))
  const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
  const openEventsByComp = new Map<string, Array<DowntimeEventItem>>()
  for (const evt of events) {
    if (evt.status === 'resolved') continue
    const list = openEventsByComp.get(evt.componentId) ?? []
    list.push(evt)
    openEventsByComp.set(evt.componentId, list)
  }

  for (const fieldDef of computedDefs) {
    const rule = fieldDef.computedRule!

    // Build weighted directed adjacency according to rule direction & edge filter
    const adj = new Map<string, Array<{ readonly to: string; readonly weight: number }>>()
    for (const dep of dependencies) {
      const weight = edgeWeightForRule(dep, rule, tagSlugById)
      if (weight === null) continue
      const from = rule.direction === 'downstream' ? dep.sourceId : dep.targetId
      const to = rule.direction === 'downstream' ? dep.targetId : dep.sourceId
      const list = adj.get(from) ?? []
      list.push({ to, weight })
      adj.set(from, list)
    }

    // Multi-source Dijkstra from all nodes matching the rule's source condition
    interface Entry {
      readonly dist: number
      readonly sourceId: string
      readonly pathIds: ReadonlyArray<string>
    }
    const best = new Map<string, Entry>()
    const queue: Array<{ readonly id: string; readonly dist: number }> = []

    for (const comp of components) {
      if (
        matchesRuleSource(comp, rule, tagSlugById, openEventsByComp, scheduleEval)
      ) {
        best.set(comp.id, {
          dist: 0,
          sourceId: comp.id,
          pathIds: [comp.id],
        })
        queue.push({ id: comp.id, dist: 0 })
      }
    }

    while (queue.length > 0) {
      // Small graphs (<= few thousand nodes): simple min-extract is fast & clean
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
        const existing = best.get(edge.to)
        if (!existing || nextDist < existing.dist) {
          best.set(edge.to, {
            dist: nextDist,
            sourceId: currentEntry.sourceId,
            pathIds: [...currentEntry.pathIds, edge.to],
          })
          queue.push({ id: edge.to, dist: nextDist })
        }
      }
    }

    const sortedBands = [...rule.bands].sort(
      (a, b) => a.maxDistance - b.maxDistance,
    )

    for (const comp of components) {
      const hit = best.get(comp.id)
      if (!hit) {
        if (rule.fallbackValue !== null && rule.fallbackValue !== '') {
          out[comp.id]![fieldDef.key] = {
            fieldKey: fieldDef.key,
            fieldLabel: fieldDef.label,
            value: rule.fallbackValue,
            distance: null,
            sourceComponentId: null,
            sourceComponentName: null,
            pathIds: [],
            isAlert: false,
          }
        }
        continue
      }

      let value: string | number | null = null
      if (rule.outputMode === 'distance') {
        value = hit.dist
      } else {
        const matchedBand = sortedBands.find((b) => hit.dist <= b.maxDistance)
        value = matchedBand ? matchedBand.value : rule.fallbackValue
      }

      if (value === null || value === '') continue
      const sourceComp = compById.get(hit.sourceId)
      out[comp.id]![fieldDef.key] = {
        fieldKey: fieldDef.key,
        fieldLabel: fieldDef.label,
        value,
        distance: hit.dist,
        sourceComponentId: hit.sourceId,
        sourceComponentName: sourceComp?.name ?? hit.sourceId,
        pathIds: hit.pathIds,
        isAlert: rule.flagAsAlert,
      }
    }
  }

  return out
}
