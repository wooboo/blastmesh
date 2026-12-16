import {
  SEVERITY_META,
  type ComponentItem,
  type DependencyItem,
  type DependencyType,
  type DowntimeEventItem,
  type ImpactSeverity,
} from './schema'

export interface PropagatedImpact {
  readonly event: DowntimeEventItem
  readonly sourceComponentId: string
  readonly sourceComponentName: string
  readonly severity: ImpactSeverity
  readonly isPlanned: boolean
  readonly pathIds: ReadonlyArray<string>
  readonly viaEdgeTypes: ReadonlyArray<DependencyType>
}

export interface ComponentImpactState {
  readonly componentId: string
  readonly directEvents: ReadonlyArray<DowntimeEventItem>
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
  edgeType: DependencyType,
): ImpactSeverity | null {
  if (incoming === 'operational') return null

  switch (edgeType) {
    case 'hard':
      return incoming
    case 'degraded':
      if (incoming === 'outage') return 'degraded'
      return incoming
    case 'async':
      if (incoming === 'outage' || incoming === 'degraded') return 'delayed'
      if (incoming === 'planned') return 'delayed'
      return incoming
    case 'deployment':
      // Runtime outages do not affect deployment-only edges; planned releases do.
      if (incoming === 'release') return 'release'
      return null
  }
}

export function computeImpactPropagation(params: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly monitoredComponentIds: ReadonlyArray<string>
}): PropagationSnapshot {
  const { components, dependencies, events, monitoredComponentIds } = params
  const monitoredSet = new Set(monitoredComponentIds)
  const componentById = new Map(components.map((c) => [c.id, c]))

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

  // Propagate each open event downstream via BFS with cycle protection
  for (const evt of events) {
    if (evt.status === 'resolved') continue
    const origin = componentById.get(evt.componentId)
    if (!origin) continue

    const baseSeverity = eventToDirectSeverity(evt)
    if (baseSeverity === 'operational') continue
    const isPlanned = evt.kind !== 'outage'

    interface QueueNode {
      readonly componentId: string
      readonly severity: ImpactSeverity
      readonly pathIds: ReadonlyArray<string>
      readonly viaEdgeTypes: ReadonlyArray<DependencyType>
    }

    const bestSeen = new Map<string, number>([
      [origin.id, SEVERITY_META[baseSeverity].rank],
    ])
    const queue: Array<QueueNode> = [
      {
        componentId: origin.id,
        severity: baseSeverity,
        pathIds: [origin.id],
        viaEdgeTypes: [],
      },
    ]

    while (queue.length > 0) {
      const current = queue.shift()!
      const edges = outgoing.get(current.componentId) ?? []
      for (const dep of edges) {
        if (current.pathIds.includes(dep.targetId)) continue
        const nextSeverity = propagateAcrossEdge(current.severity, dep.type)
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
        const nextEdgeTypes = [...current.viaEdgeTypes, dep.type]

        const list = propagatedByComponent.get(dep.targetId) ?? []
        list.push({
          event: evt,
          sourceComponentId: origin.id,
          sourceComponentName: origin.name,
          severity: nextSeverity,
          isPlanned,
          pathIds: nextPath,
          viaEdgeTypes: nextEdgeTypes,
        })
        propagatedByComponent.set(dep.targetId, list)

        queue.push({
          componentId: dep.targetId,
          severity: nextSeverity,
          pathIds: nextPath,
          viaEdgeTypes: nextEdgeTypes,
        })
      }
    }
  }

  const componentStates: Record<string, ComponentImpactState> = {}
  const impactedMonitoredIds: Array<string> = []

  for (const comp of components) {
    const directEvents = directEventsByComponent.get(comp.id) ?? []
    let directActiveSeverity: ImpactSeverity = 'operational'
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
        if (imp.event.kind === 'planned_downtime') {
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
