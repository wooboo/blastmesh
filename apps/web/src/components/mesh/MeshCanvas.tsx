import { useEffect, useMemo, useState } from 'react'
import {
  Background,
  Controls,
  Panel,
  ReactFlow,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
} from '@xyflow/react'
import { Button } from '@/components/ui/button'
import { evaluateComputedFields } from '@/domain/computed-fields'
import { evaluateComputedTags } from '@/domain/computed-tags'
import { computeImpactPropagation, maxSeverity } from '@/domain/propagation'
import type {
  DependencyItem,
  ImpactSeverity,
  MeshSearch,
  TagItem,
} from '@/domain/schema'
import { mixTagStyles } from '@/domain/tag-style'
import type { MeshSnapshot } from '@/server/service'
import { ComponentNode, type BlastMeshNode } from './ComponentNode'
import { ImpactEdge, type BlastMeshEdge } from './ImpactEdge'
import { layoutMeshGraph } from './layout'
import { SEVERITY_STYLES } from './status-styles'

const nodeTypes: NodeTypes = {
  component: ComponentNode,
}

const edgeTypes: EdgeTypes = {
  impact: ImpactEdge,
}

function AutoFitView({ fitKey }: { readonly fitKey: string }) {
  const { fitView } = useReactFlow()
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void fitView({ padding: 0.2, maxZoom: 1.15, duration: 220 })
    })
    return () => cancelAnimationFrame(frame)
  }, [fitKey, fitView])
  return null
}

interface MeshCanvasProps {
  readonly snapshot: MeshSnapshot
  readonly search: MeshSearch
  readonly onSelectSlug: (slug: string) => void
  readonly onSelectEdge: (edgeSlugKey: string) => void
  readonly onResetFilters: () => void
}

export function MeshCanvas({
  snapshot,
  search,
  onSelectSlug,
  onSelectEdge,
  onResetFilters,
}: MeshCanvasProps) {
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)

  const compById = useMemo(
    () => new Map(snapshot.components.map((c) => [c.id, c])),
    [snapshot.components],
  )
  const tagById = useMemo(
    () => new Map(snapshot.tags.map((t) => [t.id, t])),
    [snapshot.tags],
  )

  const selectedDepTag = useMemo(
    () =>
      search.depTag !== 'all'
        ? (snapshot.tags.find(
            (t) => t.scope === 'dependency' && t.slug === search.depTag,
          ) ?? null)
        : null,
    [snapshot.tags, search.depTag],
  )

  const selectedNodeTag = useMemo(
    () =>
      search.nodeTag !== 'all'
        ? (snapshot.tags.find(
            (t) => t.scope === 'node' && t.slug === search.nodeTag,
          ) ?? null)
        : null,
    [snapshot.tags, search.nodeTag],
  )

  const tagFilteredDeps = useMemo(
    () =>
      selectedDepTag
        ? snapshot.dependencies.filter((d) =>
            d.tagIds.includes(selectedDepTag.id),
          )
        : snapshot.dependencies,
    [snapshot.dependencies, selectedDepTag],
  )

  const activePropagation = useMemo(() => {
    if (!selectedDepTag) return snapshot.propagation
    return computeImpactPropagation({
      components: snapshot.components,
      dependencies: tagFilteredDeps,
      events: snapshot.events,
      monitoredComponentIds: snapshot.subscriptions.map((s) => s.componentId),
    })
  }, [
    selectedDepTag,
    snapshot.propagation,
    snapshot.components,
    tagFilteredDeps,
    snapshot.events,
    snapshot.subscriptions,
  ])

  const activeComputed = useMemo(() => {
    if (!selectedDepTag) return snapshot.computedFields
    return evaluateComputedFields({
      components: snapshot.components,
      dependencies: tagFilteredDeps,
      events: snapshot.events,
      tags: snapshot.tags,
      customFields: snapshot.customFields,
    })
  }, [
    selectedDepTag,
    snapshot.computedFields,
    snapshot.components,
    tagFilteredDeps,
    snapshot.events,
    snapshot.tags,
    snapshot.customFields,
  ])

  const activeComputedTags = useMemo(() => {
    if (!selectedDepTag) return snapshot.computedTags
    // Re-evaluate computed tags over the currently filtered dependency subset
    // (skipping filter if selectedDepTag itself is a computed dep tag so it stays matchable)
    if (selectedDepTag.computedRule) return snapshot.computedTags
    return evaluateComputedTags({
      components: snapshot.components,
      dependencies: tagFilteredDeps,
      events: snapshot.events,
      tags: snapshot.tags,
    })
  }, [
    selectedDepTag,
    snapshot.computedTags,
    snapshot.components,
    tagFilteredDeps,
    snapshot.events,
    snapshot.tags,
  ])

  const effectiveTagFilteredDeps = useMemo(() => {
    if (!selectedDepTag) return snapshot.dependencies
    return snapshot.dependencies.filter(
      (d) =>
        d.tagIds.includes(selectedDepTag.id) ||
        (activeComputedTags.depTagIdsByDependency[d.id] ?? []).includes(
          selectedDepTag.id,
        ),
    )
  }, [snapshot.dependencies, selectedDepTag, activeComputedTags])

  const affectedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const comp of snapshot.components) {
      const impact = activePropagation.components[comp.id]
      const compComputed = activeComputed[comp.id] ?? {}
      const hasComputedFieldAlert = Object.values(compComputed).some(
        (t) => t.isAlert,
      )
      const hasComputedTagAlert = (
        activeComputedTags.nodeTracesByComponent[comp.id] ?? []
      ).some((t) => t.isAlert)
      if (!impact) continue
      const affected =
        search.events === 'active'
          ? impact.hasActiveOutageImpact ||
            hasComputedFieldAlert ||
            hasComputedTagAlert
          : search.events === 'planned'
            ? impact.hasPlannedDowntimeImpact
            : impact.hasActiveOutageImpact ||
              impact.hasPlannedDowntimeImpact ||
              hasComputedFieldAlert ||
              hasComputedTagAlert
      if (affected) ids.add(comp.id)
    }
    return ids
  }, [
    snapshot.components,
    activePropagation.components,
    activeComputed,
    activeComputedTags,
    search.events,
  ])

  const matchingIds = useMemo(() => {
    const query = search.q.trim().toLowerCase()
    const monitoredSet = new Set(
      snapshot.subscriptions.map((s) => s.componentId),
    )

    const monitoredSubtree = new Set<string>(monitoredSet)
    if (search.mode === 'monitored') {
      const incoming = new Map<string, Array<string>>()
      for (const dep of tagFilteredDeps) {
        const list = incoming.get(dep.targetId) ?? []
        list.push(dep.sourceId)
        incoming.set(dep.targetId, list)
      }
      const queue = [...monitoredSet]
      while (queue.length > 0) {
        const curr = queue.shift()!
        for (const upstream of incoming.get(curr) ?? []) {
          if (!monitoredSubtree.has(upstream)) {
            monitoredSubtree.add(upstream)
            queue.push(upstream)
          }
        }
      }
    }

    const connectedByDepTag = new Set<string>()
    if (selectedDepTag) {
      for (const dep of effectiveTagFilteredDeps) {
        connectedByDepTag.add(dep.sourceId)
        connectedByDepTag.add(dep.targetId)
      }
    }

    const matched = new Set<string>()
    for (const comp of snapshot.components) {
      const impact = activePropagation.components[comp.id]
      if (search.team !== 'all' && comp.team !== search.team) continue
      if (
        query &&
        !comp.name.toLowerCase().includes(query) &&
        !comp.team.toLowerCase().includes(query) &&
        !comp.description.toLowerCase().includes(query)
      ) {
        continue
      }
      if (
        selectedNodeTag &&
        !comp.tagIds.includes(selectedNodeTag.id) &&
        !(activeComputedTags.nodeTagIdsByComponent[comp.id] ?? []).includes(
          selectedNodeTag.id,
        )
      ) {
        continue
      }
      if (
        selectedDepTag &&
        !connectedByDepTag.has(comp.id) &&
        !affectedIds.has(comp.id)
      ) {
        continue
      }
      if (search.mode === 'monitored' && !monitoredSubtree.has(comp.id)) {
        continue
      }
      if (search.mode === 'only_mine' && !monitoredSet.has(comp.id)) {
        continue
      }
      if (search.mode === 'impacted' && !affectedIds.has(comp.id)) {
        continue
      }
      if (
        search.events === 'active' &&
        (!impact || !impact.hasActiveOutageImpact)
      ) {
        continue
      }
      if (
        search.events === 'planned' &&
        (!impact || !impact.hasPlannedDowntimeImpact)
      ) {
        continue
      }
      matched.add(comp.id)
    }
    return matched
  }, [
    snapshot.components,
    snapshot.subscriptions,
    tagFilteredDeps,
    effectiveTagFilteredDeps,
    activePropagation.components,
    activeComputedTags,
    search,
    selectedDepTag,
    selectedNodeTag,
    affectedIds,
  ])

  const hasFilters =
    search.q.trim() !== '' ||
    search.team !== 'all' ||
    search.mode !== 'all' ||
    search.events !== 'all' ||
    selectedDepTag !== null ||
    selectedNodeTag !== null

  const hideNonMatching = hasFilters && search.display === 'hide'

  const visibleComponents = useMemo(
    () =>
      hideNonMatching
        ? snapshot.components.filter((c) => matchingIds.has(c.id))
        : snapshot.components,
    [snapshot.components, hideNonMatching, matchingIds],
  )

  const visibleDependencies = useMemo(() => {
    const baseDeps = hideNonMatching
      ? effectiveTagFilteredDeps
      : snapshot.dependencies
    return hideNonMatching
      ? baseDeps.filter(
          (d) => matchingIds.has(d.sourceId) && matchingIds.has(d.targetId),
        )
      : baseDeps
  }, [
    snapshot.dependencies,
    effectiveTagFilteredDeps,
    hideNonMatching,
    matchingIds,
  ])

  const positions = useMemo(
    () => layoutMeshGraph(visibleComponents, visibleDependencies, affectedIds),
    [visibleComponents, visibleDependencies, affectedIds],
  )

  const nodes: Array<BlastMeshNode> = useMemo(() => {
    const incomingDepByTarget = new Map<string, Array<DependencyItem>>()
    for (const dep of tagFilteredDeps) {
      const list = incomingDepByTarget.get(dep.targetId) ?? []
      list.push(dep)
      incomingDepByTarget.set(dep.targetId, list)
    }

    const nodeGraphFieldDefs = snapshot.customFields.filter(
      (f) => f.scope === 'node' && f.showOnGraph,
    )

    return visibleComponents.map((comp) => {
      const impact = activePropagation.components[comp.id]!
      const pos = positions[comp.id] ?? { x: 0, y: 0 }
      const hasDowntimeInView = affectedIds.has(comp.id)
      const computedNodeTagIds =
        activeComputedTags.nodeTagIdsByComponent[comp.id] ?? []
      const mergedNodeTagIds = Array.from(
        new Set([...comp.tagIds, ...computedNodeTagIds]),
      )
      const nodeTags = mergedNodeTagIds
        .map((id) => tagById.get(id))
        .filter((t): t is TagItem => Boolean(t))
      const mixedStyle = mixTagStyles(nodeTags)
      const graphFields: Array<{
        readonly label: string
        readonly value: string
        readonly isAlert?: boolean
      }> = []
      for (const f of nodeGraphFieldDefs) {
        if (f.computedRule) {
          const trace = activeComputed[comp.id]?.[f.key]
          if (trace) {
            graphFields.push({
              label: f.label,
              value: String(trace.value),
              isAlert: trace.isAlert,
            })
          }
        } else {
          const v = comp.customFields[f.key]
          if (v !== undefined) {
            graphFields.push({
              label: f.label,
              value: typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v),
            })
          }
        }
      }

      let summaryHeadline: string | null = null
      let summarySubtext: string | null = null
      let externalRef: string | null = null

      if (hasDowntimeInView) {
        const directDowntime = impact.directEvents.find((e) =>
          search.events === 'planned'
            ? e.kind === 'planned_downtime'
            : search.events === 'active'
              ? e.kind === 'outage'
              : e.kind === 'outage' || e.kind === 'planned_downtime',
        )

        if (directDowntime) {
          summaryHeadline = directDowntime.title
          summarySubtext = directDowntime.description || null
          externalRef = directDowntime.externalRef
        } else {
          const relevantPropagated = impact.propagatedImpacts.find((imp) =>
            search.events === 'planned'
              ? imp.event.kind === 'planned_downtime'
              : search.events === 'active'
                ? imp.event.kind === 'outage'
                : imp.event.kind === 'outage' ||
                  imp.event.kind === 'planned_downtime',
          )
          if (relevantPropagated) {
            summaryHeadline = `← ${relevantPropagated.sourceComponentName}`
            const directEdge = (incomingDepByTarget.get(comp.id) ?? []).find(
              (d) =>
                d.sourceId ===
                relevantPropagated.pathIds[
                  relevantPropagated.pathIds.length - 2
                ],
            )
            summarySubtext =
              directEdge?.impactDescription || relevantPropagated.event.title
            externalRef = relevantPropagated.event.externalRef
          }
        }
      }

      return {
        id: comp.id,
        type: 'component',
        position: { x: pos.x, y: pos.y },
        data: {
          component: comp,
          impact,
          nodeTags,
          mixedStyle,
          graphFields,
          isSelected: search.selected === comp.slug,
          dimmed: !hideNonMatching && hasFilters && !matchingIds.has(comp.id),
          hasDowntimeInView,
          summaryHeadline,
          summarySubtext,
          externalRef,
        },
      }
    })
  }, [
    tagFilteredDeps,
    activePropagation.components,
    visibleComponents,
    positions,
    affectedIds,
    tagById,
    snapshot.customFields,
    activeComputed,
    activeComputedTags,
    search.selected,
    search.events,
    hideNonMatching,
    hasFilters,
    matchingIds,
  ])

  const edges: Array<BlastMeshEdge> = useMemo(() => {
    const bundles = new Map<
      string,
      {
        readonly sourceId: string
        readonly targetId: string
        readonly deps: Array<DependencyItem>
      }
    >()

    for (const dep of visibleDependencies) {
      const key = `${dep.sourceId}::${dep.targetId}`
      const existing = bundles.get(key)
      if (existing) {
        existing.deps.push(dep)
      } else {
        bundles.set(key, {
          sourceId: dep.sourceId,
          targetId: dep.targetId,
          deps: [dep],
        })
      }
    }

    const depGraphFieldDefs = snapshot.customFields.filter(
      (f) => f.scope === 'dependency' && f.showOnGraph,
    )

    const result: Array<BlastMeshEdge> = []
    for (const [key, bundle] of bundles) {
      const reverseKey = `${bundle.targetId}::${bundle.sourceId}`
      const isBidirectional = bundles.has(reverseKey)

      const srcPos = positions[bundle.sourceId]
      const tgtPos = positions[bundle.targetId]
      const isReverse = Boolean(srcPos && tgtPos && srcPos.x > tgtPos.x)

      const matchingDeps = selectedDepTag
        ? bundle.deps.filter(
            (d) =>
              d.tagIds.includes(selectedDepTag.id) ||
              (activeComputedTags.depTagIdsByDependency[d.id] ?? []).includes(
                selectedDepTag.id,
              ),
          )
        : bundle.deps

      const depsForStyle = matchingDeps.length > 0 ? matchingDeps : bundle.deps
      const uniqueTagIds = Array.from(
        new Set(
          depsForStyle.flatMap((d) => [
            ...d.tagIds,
            ...(activeComputedTags.depTagIdsByDependency[d.id] ?? []),
          ]),
        ),
      )
      const depTags = uniqueTagIds
        .map((id) => tagById.get(id))
        .filter((t): t is TagItem => Boolean(t))
      const mixedStyle = mixTagStyles(depTags)
      const graphFields: Array<{ readonly label: string; readonly value: string }> = []
      const seenFieldPair = new Set<string>()
      for (const dep of depsForStyle) {
        for (const f of depGraphFieldDefs) {
          const v = dep.customFields[f.key]
          if (v === undefined) continue
          const formatted =
            typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)
          const pairKey = `${f.label}:${formatted}`
          if (seenFieldPair.has(pairKey)) continue
          seenFieldPair.add(pairKey)
          graphFields.push({ label: f.label, value: formatted })
        }
      }

      let activeSeverity: ImpactSeverity | null = null
      let plannedSeverity: ImpactSeverity | null = null
      let reachesMonitored = false

      for (const dep of matchingDeps) {
        const st = activePropagation.edges[dep.id]
        if (!st) continue
        if (st.activeSeverity) {
          activeSeverity = activeSeverity
            ? maxSeverity(activeSeverity, st.activeSeverity)
            : st.activeSeverity
        }
        if (st.plannedSeverity) {
          plannedSeverity = plannedSeverity
            ? maxSeverity(plannedSeverity, st.plannedSeverity)
            : st.plannedSeverity
        }
        if (st.reachesMonitored) {
          reachesMonitored = true
        }
      }

      const tagDimmed = selectedDepTag !== null && matchingDeps.length === 0
      const dimmed =
        tagDimmed ||
        (!hideNonMatching &&
          hasFilters &&
          (!matchingIds.has(bundle.sourceId) ||
            !matchingIds.has(bundle.targetId)))

      const srcComp = compById.get(bundle.sourceId)
      const tgtComp = compById.get(bundle.targetId)
      const edgeSlugKey = `${srcComp?.slug ?? bundle.sourceId}:${tgtComp?.slug ?? bundle.targetId}`
      const isHovered = hoveredEdgeId === key
      const isSelected = search.edge === edgeSlugKey

      result.push({
        id: key,
        source: bundle.sourceId,
        target: bundle.targetId,
        sourceHandle: isReverse ? 'left-source' : 'right-source',
        targetHandle: isReverse ? 'right-target' : 'left-target',
        type: 'impact',
        zIndex: isSelected ? 20 : isHovered ? 15 : 0,
        data: {
          edgeSlugKey,
          sourceName: srcComp?.name ?? bundle.sourceId,
          targetName: tgtComp?.name ?? bundle.targetId,
          dependencies: depsForStyle,
          depTags,
          mixedStyle,
          graphFields,
          activeSeverity,
          plannedSeverity,
          reachesMonitored,
          isBidirectional,
          isReverse,
          isHovered,
          isSelected,
          dimmed,
          eventFilter: search.events,
        },
      })
    }

    return result
  }, [
    activePropagation.edges,
    activeComputedTags,
    visibleDependencies,
    positions,
    compById,
    tagById,
    selectedDepTag,
    hideNonMatching,
    hasFilters,
    matchingIds,
    hoveredEdgeId,
    search.edge,
    search.events,
  ])

  const fitKey = `${search.display}:${search.depTag}:${search.nodeTag}:${visibleComponents.map((c) => c.id).join(',')}`

  if (snapshot.components.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-center text-sm text-muted-foreground">
        No components registered yet. Open the Components page to add your first
        system.
      </div>
    )
  }

  if (visibleComponents.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm text-muted-foreground">
          No components match the current filter.
        </p>
        <Button variant="outline" size="sm" onClick={onResetFilters}>
          Reset filters
        </Button>
      </div>
    )
  }

  return (
    <div className="relative h-full w-full">
      <ReactFlow
        className="h-full w-full"
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2, maxZoom: 1.15 }}
        minZoom={0.35}
        maxZoom={1.6}
        nodesDraggable={false}
        nodesConnectable={false}
        onNodeClick={(_evt, node) => {
          onSelectSlug(node.data.component.slug)
        }}
        onEdgeClick={(_evt, edge) => {
          if (edge.data?.edgeSlugKey) {
            onSelectEdge(edge.data.edgeSlugKey)
          }
        }}
        onEdgeMouseEnter={(_evt, edge) => {
          setHoveredEdgeId(edge.id)
        }}
        onEdgeMouseLeave={() => {
          setHoveredEdgeId(null)
        }}
      >
        <AutoFitView fitKey={fitKey} />
        <Background gap={22} size={1} color="var(--border)" />
        <Controls showInteractive={false} />
        <Panel
          position="bottom-center"
          className="pointer-events-auto hidden rounded-lg border bg-card/95 px-3 py-1.5 text-xs shadow-xs backdrop-blur-xs sm:block"
        >
          <div className="flex flex-wrap items-center gap-3">
            {(['outage', 'degraded', 'delayed', 'planned'] as const).map(
              (sev) => (
                <span key={sev} className="inline-flex items-center gap-1.5">
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: SEVERITY_STYLES[sev].colorVar }}
                  />
                  <span className="text-muted-foreground">
                    {SEVERITY_STYLES[sev].label}
                  </span>
                </span>
              ),
            )}
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-muted-foreground/50" />
              <span className="text-muted-foreground">Operational</span>
            </span>
          </div>
        </Panel>
      </ReactFlow>
    </div>
  )
}
