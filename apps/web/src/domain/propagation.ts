import { classifyDownComponents, DEFAULT_DOWN_TAGS } from './alert-tags'
import { propagateImpact, type DependencyImpact } from './impact'
import {
  SEVERITY_META,
  type ComponentItem,
  type DependencyItem,
  type DowntimeEventItem,
  type ImpactSeverity,
  type TagItem,
} from './schema'

export type PropagationSource =
  | { readonly kind: 'event'; readonly event: DowntimeEventItem }
  | {
      readonly kind: 'component'
      readonly componentId: string
      readonly componentName: string
    }

export interface PropagatedImpact {
  readonly source: PropagationSource
  readonly sourceComponentId: string
  readonly sourceComponentName: string
  readonly severity: ImpactSeverity
  readonly isPlanned: boolean
  readonly pathIds: ReadonlyArray<string>
  readonly viaImpacts: ReadonlyArray<DependencyImpact>
}

export interface ComponentImpactState {
  readonly componentId: string
  readonly directEvents: ReadonlyArray<DowntimeEventItem>
  readonly isProbeDown: boolean
  readonly directActiveSeverity: ImpactSeverity
  readonly directPlannedSeverity: ImpactSeverity
  readonly propagatedImpacts: ReadonlyArray<PropagatedImpact>
  readonly effectiveSeverity: ImpactSeverity
  readonly hasActiveOutageImpact: boolean
  readonly hasPlannedDowntimeImpact: boolean
  readonly isMonitored: boolean
}

export interface EdgeImpactState {
  readonly dependencyId: string
  readonly activeSeverity: ImpactSeverity | null
  readonly plannedSeverity: ImpactSeverity | null
  readonly reachesMonitored: boolean
}

export interface PropagationSnapshot {
  readonly components: Readonly<Record<string, ComponentImpactState>>
  readonly edges: Readonly<Record<string, EdgeImpactState>>
  readonly impactedMonitoredIds: ReadonlyArray<string>
}

export function maxSeverity(
  a: ImpactSeverity,
  b: ImpactSeverity,
): ImpactSeverity {
  return SEVERITY_META[a].rank >= SEVERITY_META[b].rank ? a : b
}

export function eventToDirectSeverity(
  event: DowntimeEventItem,
): ImpactSeverity {
  if (event.status === 'resolved') return 'operational'
  if (event.kind === 'outage') return 'outage'
  if (event.kind === 'planned_downtime') return 'planned'
  return 'release'
}

export function propagateAcrossEdge(
  incoming: ImpactSeverity,
  impact: DependencyImpact,
): ImpactSeverity | null {
  return propagateImpact(incoming, impact)
}

export function computeImpactPropagation(params: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tags?: ReadonlyArray<TagItem>
  readonly downTags?: ReadonlyArray<string>
  readonly monitoredComponentIds: ReadonlyArray<string>
}): PropagationSnapshot {
  const { components, dependencies, events, monitoredComponentIds } = params
  const monitoredSet = new Set(monitoredComponentIds)
  const componentById = new Map(components.map((c) => [c.id, c]))
  const { activeDown } = classifyDownComponents(
    components,
    params.tags ?? [],
    new Set(params.downTags ?? DEFAULT_DOWN_TAGS),
  )

  // Outgoing adjacency: upstream (sourceId) -> downstream edges
  const outgoing = new Map<string, Array<DependencyItem>>()
  // Reverse adjacency for monitored reachability
  const incoming = new Map<string, Array<DependencyItem>>()
  for (const dep of dependencies) {
    const outList = outgoing.get(dep.sourceId) ?? []
    outList.push(dep)
    outgoing.set(dep.sourceId, outList)

    const inList = incoming.get(dep.targetId) ?? []
    inList.push(dep)
    incoming.set(dep.targetId, inList)
  }

  // Compute all nodes that can reach any monitored node (including monitored nodes themselves)
  const upstreamOfMonitored = new Set<string>(monitoredSet)
  const revQueue = [...monitoredSet]
  while (revQueue.length > 0) {
    const curr = revQueue.shift()!
    for (const dep of incoming.get(curr) ?? []) {
      if (!upstreamOfMonitored.has(dep.sourceId)) {
        upstreamOfMonitored.add(dep.sourceId)
        revQueue.push(dep.sourceId)
      }
    }
  }

  const directEventsByComponent = new Map<string, Array<DowntimeEventItem>>()
  for (const evt of events) {
    if (evt.status === 'resolved') continue
    const list = directEventsByComponent.get(evt.componentId) ?? []
    list.push(evt)
    directEventsByComponent.set(evt.componentId, list)
  }

  const propagatedByComponent = new Map<string, Array<PropagatedImpact>>()
  const edgeActiveSeverity = new Map<string, ImpactSeverity>()
  const edgePlannedSeverity = new Map<string, ImpactSeverity>()

  function propagateFromSource(
    origin: ComponentItem,
    baseSeverity: ImpactSeverity,
    isPlanned: boolean,
    source: PropagationSource,
  ) {
    interface QueueNode {
      readonly componentId: string
      readonly severity: ImpactSeverity
      readonly pathIds: ReadonlyArray<string>
      readonly viaImpacts: ReadonlyArray<DependencyImpact>
    }

    const bestSeen = new Map<string, number>([
      [origin.id, SEVERITY_META[baseSeverity].rank],
    ])
    const queue: Array<QueueNode> = [
      {
        componentId: origin.id,
        severity: baseSeverity,
        pathIds: [origin.id],
        viaImpacts: [],
      },
    ]

    while (queue.length > 0) {
      const current = queue.shift()!
      const edges = outgoing.get(current.componentId) ?? []
      for (const dep of edges) {
        if (current.pathIds.includes(dep.targetId)) continue
        const nextSeverity = propagateImpact(current.severity, dep.impact)
        if (!nextSeverity || nextSeverity === 'operational') continue

        // Record impact flowing across this edge
        if (isPlanned) {
          const prev = edgePlannedSeverity.get(dep.id)
          edgePlannedSeverity.set(
            dep.id,
            prev ? maxSeverity(prev, nextSeverity) : nextSeverity,
          )
        } else {
          const prev = edgeActiveSeverity.get(dep.id)
          edgeActiveSeverity.set(
            dep.id,
            prev ? maxSeverity(prev, nextSeverity) : nextSeverity,
          )
        }

        const nextRank = SEVERITY_META[nextSeverity].rank
        const seenRank = bestSeen.get(dep.targetId) ?? -1
        if (nextRank <= seenRank) continue
        bestSeen.set(dep.targetId, nextRank)

        const nextPath = [...current.pathIds, dep.targetId]
        const nextImpacts = [...current.viaImpacts, dep.impact]

        const list = propagatedByComponent.get(dep.targetId) ?? []
        list.push({
          source,
          sourceComponentId: origin.id,
          sourceComponentName: origin.name,
          severity: nextSeverity,
          isPlanned,
          pathIds: nextPath,
          viaImpacts: nextImpacts,
        })
        propagatedByComponent.set(dep.targetId, list)

        queue.push({
          componentId: dep.targetId,
          severity: nextSeverity,
          pathIds: nextPath,
          viaImpacts: nextImpacts,
        })
      }
    }
  }

  // Propagate each open recorded event downstream via BFS with cycle protection
  for (const evt of events) {
    if (evt.status === 'resolved') continue
    const origin = componentById.get(evt.componentId)
    if (!origin) continue

    const baseSeverity = eventToDirectSeverity(evt)
    if (baseSeverity === 'operational') continue
    const isPlanned = evt.kind !== 'outage'

    propagateFromSource(origin, baseSeverity, isPlanned, {
      kind: 'event',
      event: evt,
    })
  }

  // Propagate each unmuted down component (probe / check-in) downstream, skipping components
  // that already have an active recorded outage event so they are not counted or drawn twice.
  for (const comp of components) {
    if (!activeDown.has(comp.id)) continue
    const hasRecordedOutage = (directEventsByComponent.get(comp.id) ?? []).some(
      (evt) => evt.kind === 'outage',
    )
    if (hasRecordedOutage) continue
    propagateFromSource(comp, 'outage', false, {
      kind: 'component',
      componentId: comp.id,
      componentName: comp.name,
    })
  }

  const componentStates: Record<string, ComponentImpactState> = {}
  const impactedMonitoredIds: Array<string> = []

  for (const comp of components) {
    const directEvents = directEventsByComponent.get(comp.id) ?? []
    const isProbeDown = activeDown.has(comp.id)
    let directActiveSeverity: ImpactSeverity = isProbeDown
      ? 'outage'
      : 'operational'
    let directPlannedSeverity: ImpactSeverity = 'operational'

    for (const evt of directEvents) {
      const sev = eventToDirectSeverity(evt)
      if (evt.kind === 'outage') {
        directActiveSeverity = maxSeverity(directActiveSeverity, sev)
      } else {
        directPlannedSeverity = maxSeverity(directPlannedSeverity, sev)
      }
    }

    const propagatedImpacts = propagatedByComponent.get(comp.id) ?? []
    let effectiveSeverity = maxSeverity(
      directActiveSeverity,
      directPlannedSeverity,
    )
    let hasActiveOutageImpact = directActiveSeverity !== 'operational'
    let hasPlannedDowntimeImpact = directPlannedSeverity === 'planned'

    for (const imp of propagatedImpacts) {
      effectiveSeverity = maxSeverity(effectiveSeverity, imp.severity)
      if (imp.isPlanned) {
        if (
          imp.source.kind === 'event' &&
          imp.source.event.kind === 'planned_downtime'
        ) {
          hasPlannedDowntimeImpact = true
        }
      } else {
        hasActiveOutageImpact = true
      }
    }

    const isMonitored = monitoredSet.has(comp.id)
    if (isMonitored && effectiveSeverity !== 'operational') {
      impactedMonitoredIds.push(comp.id)
    }

    componentStates[comp.id] = {
      componentId: comp.id,
      directEvents,
      isProbeDown,
      directActiveSeverity,
      directPlannedSeverity,
      propagatedImpacts,
      effectiveSeverity,
      hasActiveOutageImpact,
      hasPlannedDowntimeImpact,
      isMonitored,
    }
  }

  const edgeStates: Record<string, EdgeImpactState> = {}
  for (const dep of dependencies) {
    const activeSeverity = edgeActiveSeverity.get(dep.id) ?? null
    const plannedSeverity = edgePlannedSeverity.get(dep.id) ?? null
    const reachesMonitored =
      (activeSeverity !== null || plannedSeverity !== null) &&
      upstreamOfMonitored.has(dep.targetId)

    edgeStates[dep.id] = {
      dependencyId: dep.id,
      activeSeverity,
      plannedSeverity,
      reachesMonitored,
    }
  }

  return {
    components: componentStates,
    edges: edgeStates,
    impactedMonitoredIds,
  }
}
