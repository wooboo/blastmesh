import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  ConnectionMode,
  Controls,
  Panel,
  ReactFlow,
  useReactFlow,
  type Connection,
  type EdgeTypes,
  type FinalConnectionState,
  type FitViewOptions,
  type NodeTypes,
  type OnConnectStartParams,
  type ReactFlowInstance,
} from '@xyflow/react'
import {
  Crosshair,
  LayoutGrid,
  Maximize2,
  Network,
  Plus,
  RotateCcw,
  Search,
  Workflow,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { listProblems } from '@/domain/alert-tags'
import { evaluateComputedFields } from '@/domain/computed-fields'
import { evaluateComputedTags } from '@/domain/computed-tags'
import { computeImpactPropagation, maxSeverity } from '@/domain/propagation'
import { computeHoverPathHighlight } from '@/domain/path-highlight'
import {
  parseMultiFilter,
  SEVERITY_META,
  type DependencyItem,
  type GraphLayoutMode,
  type ImpactSeverity,
  type MeshSearch,
  type TagItem,
} from '@/domain/schema'
import { mixTagStyles } from '@/domain/tag-style'
import { formatMinutesCompact } from '@/domain/tag-schedules'
import { cn } from '@/lib/utils'
import { saveComponentPositionsFn } from '@/server/functions'
import type { MeshSnapshot } from '@/server/service'
import { ComponentNode, type BlastMeshNode } from './ComponentNode'
import {
  QuickAddNodeDialog,
  QuickConnectEdgeDialog,
  type QuickAddNodeRequest,
  type QuickConnectRequest,
} from './GraphQuickCreateDialogs'
import { ViewOptions, type MeshView } from './ViewOptions'
import { ImpactEdge, type BlastMeshEdge } from './ImpactEdge'
import {
  computeNeighborNodePosition,
  layoutFilteredMeshGraph,
  resolveConnectionDirection,
  type LayoutPosition,
  type NeighborSide,
} from './layout'
import { SEVERITY_STYLES } from './status-styles'

const nodeTypes: NodeTypes = {
  component: ComponentNode,
}

const edgeTypes: EdgeTypes = {
  impact: ImpactEdge,
}

/** The same as the `side` variant in styles.css. */
const SIDE_LAYOUT = '(width >= 64rem) or ((width >= 48rem) and (orientation: landscape))'

/** Room around the fitted nodes. With the tools on the sides the map gets the whole height. */
function fitPadding(): FitViewOptions['padding'] {
  return typeof window !== 'undefined' && window.matchMedia(SIDE_LAYOUT).matches
    ? { top: '24px', bottom: '24px', left: '56px', right: '168px' }
    : 0.2
}

function ToolbarSeparator() {
  return <div className="mx-0.5 h-4 w-px bg-border side:my-0.5 side:h-px side:w-full" />
}

function AutoFitView({
  fitKey,
  focusNodeIds,
}: {
  readonly fitKey: string
  readonly focusNodeIds?: ReadonlyArray<string>
}) {
  const { fitView } = useReactFlow()
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      void fitView({
        ...(focusNodeIds && focusNodeIds.length > 0
          ? { nodes: focusNodeIds.map((id) => ({ id })) }
          : {}),
        padding: fitPadding(),
        maxZoom: 1.15,
        duration: 220,
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [fitKey, fitView])
  return null
}

function FitRegionController({
  request,
}: {
  readonly request: {
    readonly nonce: number
    readonly nodeIds: ReadonlyArray<string>
  } | null
}) {
  const { fitView } = useReactFlow()
  useEffect(() => {
    if (!request || request.nodeIds.length === 0) return
    // Wait two frames so any freshly relayouted node positions are committed in React Flow
    let frame2 = 0
    const frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        void fitView({
          nodes: request.nodeIds.map((id) => ({ id })),
          padding: fitPadding(),
          maxZoom: 1.35,
          duration: 300,
        })
      })
    })
    return () => {
      cancelAnimationFrame(frame1)
      if (frame2) cancelAnimationFrame(frame2)
    }
  }, [request, fitView])
  return null
}

interface MeshCanvasProps {
  readonly snapshot: MeshSnapshot
  readonly search: MeshSearch
  readonly canEditLayout?: boolean
  /** Components left by search and filters; null when none is set. */
  readonly matchIds?: ReadonlySet<string> | null
  /** Opens a component with its neighbours. */
  readonly onFocusSlug: (slug: string) => void
  readonly onViewChange: (patch: Partial<MeshView>) => void
  readonly onSelectEdge: (edgeSlugKey: string) => void
  readonly onResetFilters: () => void
  readonly onMutated?: () => Promise<void>
}

function hoveredId(target: EventTarget | null, selector: string): string | null {
  return target instanceof Element
    ? (target.closest(selector)?.getAttribute('data-id') ?? null)
    : null
}

export function MeshCanvas({
  snapshot,
  search,
  matchIds = null,
  canEditLayout = false,
  onFocusSlug,
  onViewChange,
  onSelectEdge,
  onResetFilters,
  onMutated,
}: MeshCanvasProps) {
  const [pinnedNodeId, setPinnedNodeId] = useState<string | null>(null)
  const [pinnedEdgeKey, setPinnedEdgeKey] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  // The browser can skip the leave event of an element that is redrawn under the pointer, which
  // left the highlight on. So every move on the page tells what is hovered.
  useEffect(() => {
    const onMove = (evt: PointerEvent) => {
      if (evt.pointerType === 'touch') return
      setHoveredNodeId(hoveredId(evt.target, '.react-flow__node'))
      setHoveredEdgeId(hoveredId(evt.target, '.react-flow__edge'))
    }
    const onLeavePage = () => {
      setHoveredNodeId(null)
      setHoveredEdgeId(null)
    }
    const page = document.documentElement
    page.addEventListener('pointermove', onMove)
    page.addEventListener('pointerleave', onLeavePage)
    return () => {
      page.removeEventListener('pointermove', onMove)
      page.removeEventListener('pointerleave', onLeavePage)
    }
  }, [])
  // React Flow removes every edge until it has measured its nodes again when a node comes back
  // without its size. Hovering makes new node objects, so they have to carry the size.
  const measuredRef = useRef(new Map<string, { width: number; height: number }>())
  const [isConnecting, setIsConnecting] = useState(false)
  const [quickAddRequest, setQuickAddRequest] =
    useState<QuickAddNodeRequest | null>(null)
  const [quickConnectRequest, setQuickConnectRequest] =
    useState<QuickConnectRequest | null>(null)
  const rfInstanceRef = useRef<ReactFlowInstance<
    BlastMeshNode,
    BlastMeshEdge
  > | null>(null)
  const connectStartRef = useRef<{
    readonly nodeId: string
    readonly handleId: string | null
    readonly clientX: number
    readonly clientY: number
    connected: boolean
  } | null>(null)
  const suppressHandleClickUntilRef = useRef(0)
  const [layoutMode, setLayoutMode] = useState<GraphLayoutMode>(
    snapshot.graph.layoutMode === 'dagre-tb'
      ? 'dagre-lr'
      : snapshot.graph.layoutMode,
  )
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null)
  const [focusEdge, setFocusEdge] = useState<{
    readonly sourceId: string
    readonly targetId: string
  } | null>(null)
  const [dragPositions, setDragPositions] = useState<
    Record<string, LayoutPosition>
  >({})
  const [layoutVersion, setLayoutVersion] = useState(0)
  const [fitRegionRequest, setFitRegionRequest] = useState<{
    readonly nonce: number
    readonly nodeIds: ReadonlyArray<string>
  } | null>(null)

  // Reset local layout/pin overrides when switching graphs
  useEffect(() => {
    setPinnedNodeId(null)
    setPinnedEdgeKey(null)
    setHoveredNodeId(null)
    setHoveredEdgeId(null)
    setFocusNodeId(null)
    setFocusEdge(null)
    setDragPositions({})
    setFitRegionRequest(null)
    setLayoutMode(
      snapshot.graph.layoutMode === 'dagre-tb'
        ? 'dagre-lr'
        : snapshot.graph.layoutMode,
    )
    setLayoutVersion((v) => v + 1)
  }, [snapshot.graph.id, snapshot.graph.layoutMode])

  const handleInspectEdge = useCallback(
    (edgeSlugKey: string) => {
      onSelectEdge(edgeSlugKey)
    },
    [onSelectEdge],
  )

  const handleApplyRelayout = useCallback(
    (nextMode: Exclude<GraphLayoutMode, 'focus' | 'dagre-tb'>) => {
      setLayoutMode(nextMode)
      setFocusNodeId(null)
      setFocusEdge(null)
      setDragPositions({})
      setLayoutVersion((v) => v + 1)
      if (canEditLayout) {
        void saveComponentPositionsFn({
          data: {
            graphId: snapshot.graph.id,
            layoutMode: nextMode,
            clearAll: true,
            positions: [],
          },
        })
      }
    },
    [canEditLayout, snapshot.graph.id],
  )

  const handleFocusOnNode = useCallback(
    (nodeId: string, pathNodeIds?: ReadonlyArray<string>) => {
      setPinnedEdgeKey(null)
      setPinnedNodeId(nodeId)
      setFocusEdge(null)
      setFocusNodeId(nodeId)
      setLayoutMode('focus')
      setDragPositions({})
      const targetIds =
        pathNodeIds && pathNodeIds.length > 0 ? pathNodeIds : [nodeId]
      setFitRegionRequest({ nonce: Date.now(), nodeIds: targetIds })
    },
    [],
  )

  const handleFocusOnEdge = useCallback(
    (
      edgePair: { readonly key: string; readonly sourceId: string; readonly targetId: string },
      pathNodeIds: ReadonlyArray<string>,
    ) => {
      setPinnedNodeId(null)
      setPinnedEdgeKey(edgePair.key)
      setFocusNodeId(null)
      setFocusEdge({
        sourceId: edgePair.sourceId,
        targetId: edgePair.targetId,
      })
      setLayoutMode('focus')
      setDragPositions({})
      const targetIds =
        pathNodeIds.length > 0
          ? pathNodeIds
          : [edgePair.sourceId, edgePair.targetId]
      setFitRegionRequest({ nonce: Date.now(), nodeIds: targetIds })
    },
    [],
  )

  const handleZoomToSelection = useCallback(
    (pathNodeIds: ReadonlyArray<string>) => {
      if (pathNodeIds.length === 0) return
      setFitRegionRequest({ nonce: Date.now(), nodeIds: pathNodeIds })
    },
    [],
  )

  const positionsRef = useRef<Record<string, LayoutPosition>>({})

  const handleAddFromNode = useCallback(
    (componentId: string, side: NeighborSide) => {
      if (!canEditLayout) return
      if (Date.now() < suppressHandleClickUntilRef.current) return
      const anchor = snapshot.components.find((c) => c.id === componentId)
      if (!anchor) return
      const anchorPos = positionsRef.current[componentId] ?? { x: 100, y: 100 }
      const existing = Object.values(positionsRef.current)
      const nextPos = computeNeighborNodePosition(anchorPos, side, existing)
      setQuickAddRequest({
        anchorComponent: anchor,
        side,
        position: nextPos,
      })
    },
    [canEditLayout, snapshot.components],
  )

  const handleAddStandaloneNode = useCallback(() => {
    if (!canEditLayout) return
    const existing = Object.values(positionsRef.current)
    const maxX = existing.reduce((m, p) => Math.max(m, p.x), 0)
    const avgY =
      existing.length > 0
        ? Math.round(
            existing.reduce((s, p) => s + p.y, 0) / existing.length,
          )
        : 120
    setQuickAddRequest({
      anchorComponent: null,
      side: null,
      position: { x: existing.length > 0 ? maxX + 300 : 120, y: avgY },
    })
  }, [canEditLayout])

  const getPointerCoords = (event: MouseEvent | TouchEvent) => {
    if ('changedTouches' in event && event.changedTouches.length > 0) {
      const t = event.changedTouches[0]!
      return { clientX: t.clientX, clientY: t.clientY }
    }
    if ('touches' in event && event.touches.length > 0) {
      const t = event.touches[0]!
      return { clientX: t.clientX, clientY: t.clientY }
    }
    const me = event as MouseEvent
    return { clientX: me.clientX, clientY: me.clientY }
  }

  const handleConnectStart = useCallback(
    (event: MouseEvent | TouchEvent, params: OnConnectStartParams) => {
      if (!canEditLayout || !params.nodeId) return
      const { clientX, clientY } = getPointerCoords(event)
      connectStartRef.current = {
        nodeId: params.nodeId,
        handleId: params.handleId,
        clientX,
        clientY,
        connected: false,
      }
      setIsConnecting(true)
    },
    [canEditLayout],
  )

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!canEditLayout) return
      if (!connection.source || !connection.target) return
      if (connection.source === connection.target) return
      if (connectStartRef.current) {
        connectStartRef.current.connected = true
      }
      const { sourceId, targetId } = resolveConnectionDirection(
        connection.source,
        connection.sourceHandle,
        connection.target,
      )
      const source = snapshot.components.find((c) => c.id === sourceId)
      const target = snapshot.components.find((c) => c.id === targetId)
      if (!source || !target) return
      setQuickConnectRequest({ source, target })
    },
    [canEditLayout, snapshot.components],
  )

  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, connectionState: FinalConnectionState) => {
      setIsConnecting(false)
      const start = connectStartRef.current
      connectStartRef.current = null
      suppressHandleClickUntilRef.current = Date.now() + 250
      if (!canEditLayout || !start) return
      if (start.connected || connectionState.isValid) return

      const { clientX, clientY } = getPointerCoords(event)
      const dist = Math.hypot(clientX - start.clientX, clientY - start.clientY)
      const side: NeighborSide =
        start.handleId === 'add-left' ||
        start.handleId === 'left-source' ||
        start.handleId === 'left-target'
          ? 'upstream'
          : 'downstream'

      const anchor = snapshot.components.find((c) => c.id === start.nodeId)
      if (!anchor) return

      // Micro-movement on the + handle counts as a click
      if (dist < 8) {
        if (start.handleId === 'add-left' || start.handleId === 'add-right') {
          const anchorPos = positionsRef.current[start.nodeId] ?? {
            x: 100,
            y: 100,
          }
          const nextPos = computeNeighborNodePosition(
            anchorPos,
            side,
            Object.values(positionsRef.current),
          )
          setQuickAddRequest({
            anchorComponent: anchor,
            side,
            position: nextPos,
          })
        }
        return
      }

      // Check if released over any part of an existing node card
      const elements = document.elementsFromPoint(clientX, clientY)
      let droppedNodeId: string | null = null
      for (const el of elements) {
        const nodeEl = el.closest?.('.react-flow__node') as HTMLElement | null
        if (nodeEl?.dataset.id) {
          droppedNodeId = nodeEl.dataset.id
          break
        }
      }

      if (droppedNodeId && droppedNodeId !== start.nodeId) {
        const { sourceId, targetId } = resolveConnectionDirection(
          start.nodeId,
          start.handleId,
          droppedNodeId,
        )
        const source = snapshot.components.find((c) => c.id === sourceId)
        const target = snapshot.components.find((c) => c.id === targetId)
        if (source && target) {
          setQuickConnectRequest({ source, target })
        }
        return
      }

      // Released back onto the same node: cancel
      if (droppedNodeId === start.nodeId) {
        return
      }

      // Released on empty canvas: create a connected node right at the drop coordinates
      const flowPos = rfInstanceRef.current?.screenToFlowPosition({
        x: clientX,
        y: clientY,
      })
      const fallbackPos = computeNeighborNodePosition(
        positionsRef.current[start.nodeId] ?? { x: 100, y: 100 },
        side,
        Object.values(positionsRef.current),
      )
      setQuickAddRequest({
        anchorComponent: anchor,
        side,
        position: flowPos
          ? { x: Math.round(flowPos.x - 92), y: Math.round(flowPos.y - 24) }
          : fallbackPos,
      })
    },
    [canEditLayout, snapshot.components],
  )

  const compById = useMemo(
    () => new Map(snapshot.components.map((c) => [c.id, c])),
    [snapshot.components],
  )
  const tagById = useMemo(
    () => new Map(snapshot.tags.map((t) => [t.id, t])),
    [snapshot.tags],
  )

  const selectedDepTags = useMemo(() => {
    const slugs = new Set(parseMultiFilter(search.depTag))
    if (slugs.size === 0) return [] as Array<TagItem>
    return snapshot.tags.filter(
      (t) => t.scope === 'dependency' && slugs.has(t.slug),
    )
  }, [snapshot.tags, search.depTag])

  const selectedDepTagIdSet = useMemo(
    () => new Set(selectedDepTags.map((t) => t.id)),
    [selectedDepTags],
  )
  const hasDepTagFilter = selectedDepTagIdSet.size > 0
  const hasComputedDepTagSelected = useMemo(
    () => selectedDepTags.some((t) => t.computedRule !== null),
    [selectedDepTags],
  )

  // What an outage reaches follows from the whole mesh, also from components that are not shown.
  const tagFilteredDeps = useMemo(
    () =>
      hasDepTagFilter && !hasComputedDepTagSelected
        ? snapshot.mesh.dependencies.filter((d) =>
            d.tagIds.some((id) => selectedDepTagIdSet.has(id)),
          )
        : snapshot.mesh.dependencies,
    [
      snapshot.mesh.dependencies,
      hasDepTagFilter,
      hasComputedDepTagSelected,
      selectedDepTagIdSet,
    ],
  )

  const activePropagation = useMemo(() => {
    if (!hasDepTagFilter || hasComputedDepTagSelected) {
      return snapshot.propagation
    }
    return computeImpactPropagation({
      components: snapshot.mesh.components,
      dependencies: tagFilteredDeps,
      events: snapshot.mesh.events,
      tags: snapshot.tags,
      downTags: snapshot.downTags,
      monitoredComponentIds: snapshot.subscriptions.map((s) => s.componentId),
    })
  }, [
    hasDepTagFilter,
    hasComputedDepTagSelected,
    snapshot.propagation,
    snapshot.mesh.components,
    tagFilteredDeps,
    snapshot.mesh.events,
    snapshot.tags,
    snapshot.downTags,
    snapshot.subscriptions,
  ])

  const activeComputed = useMemo(() => {
    if (!hasDepTagFilter || hasComputedDepTagSelected) {
      return snapshot.computedFields
    }
    return evaluateComputedFields({
      components: snapshot.mesh.components,
      dependencies: tagFilteredDeps,
      events: snapshot.mesh.events,
      tags: snapshot.tags,
      customFields: snapshot.customFields,
      tagSchedules: snapshot.mesh.tagSchedules,
    })
  }, [
    hasDepTagFilter,
    hasComputedDepTagSelected,
    snapshot.computedFields,
    snapshot.mesh.components,
    tagFilteredDeps,
    snapshot.mesh.events,
    snapshot.tags,
    snapshot.customFields,
    snapshot.mesh.tagSchedules,
  ])

  const activeComputedTags = useMemo(() => {
    if (!hasDepTagFilter) return snapshot.computedTags
    // Re-evaluate computed tags over the currently filtered dependency subset
    // (skipping filter if any selected dep tag is itself computed so it stays matchable)
    if (hasComputedDepTagSelected) return snapshot.computedTags
    return evaluateComputedTags({
      components: snapshot.mesh.components,
      dependencies: tagFilteredDeps,
      events: snapshot.mesh.events,
      tags: snapshot.tags,
      tagSchedules: snapshot.mesh.tagSchedules,
    })
  }, [
    hasDepTagFilter,
    hasComputedDepTagSelected,
    snapshot.computedTags,
    snapshot.mesh.components,
    tagFilteredDeps,
    snapshot.mesh.events,
    snapshot.tags,
    snapshot.mesh.tagSchedules,
  ])

  const effectiveTagFilteredDeps = useMemo(() => {
    if (!hasDepTagFilter) return snapshot.dependencies
    return snapshot.dependencies.filter(
      (d) =>
        d.tagIds.some((id) => selectedDepTagIdSet.has(id)) ||
        (activeComputedTags.depTagIdsByDependency[d.id] ?? []).some((id) =>
          selectedDepTagIdSet.has(id),
        ),
    )
  }, [
    snapshot.dependencies,
    hasDepTagFilter,
    selectedDepTagIdSet,
    activeComputedTags,
  ])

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
      const hasActiveScheduledTag =
        (snapshot.tagScheduleEval.activeSchedulesByComponent[comp.id] ?? [])
          .length > 0
      if (!impact) continue
      const affected =
        search.events === 'active'
          ? impact.hasActiveOutageImpact ||
            hasComputedFieldAlert ||
            hasComputedTagAlert
          : search.events === 'planned'
            ? impact.hasPlannedDowntimeImpact || hasActiveScheduledTag
            : impact.hasActiveOutageImpact ||
              impact.hasPlannedDowntimeImpact ||
              hasActiveScheduledTag ||
              hasComputedFieldAlert ||
              hasComputedTagAlert
      if (affected) ids.add(comp.id)
    }
    return ids
  }, [
    snapshot.components,
    snapshot.tagScheduleEval.activeSchedulesByComponent,
    activePropagation.components,
    activeComputed,
    activeComputedTags,
    search.events,
  ])

  const matchingIds = useMemo(() => {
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
    if (hasDepTagFilter) {
      for (const dep of effectiveTagFilteredDeps) {
        connectedByDepTag.add(dep.sourceId)
        connectedByDepTag.add(dep.targetId)
      }
    }

    const matched = new Set<string>()
    for (const comp of snapshot.components) {
      const impact = activePropagation.components[comp.id]
      if (matchIds && !matchIds.has(comp.id)) continue
      if (
        hasDepTagFilter &&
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
    matchIds,
    search.mode,
    search.events,
    hasDepTagFilter,
    affectedIds,
  ])

  const hasFilters =
    matchIds !== null ||
    search.mode !== 'all' ||
    search.events !== 'all' ||
    hasDepTagFilter

  const hideNonMatching = hasFilters && search.display === 'hide'

  const activeComponents = useMemo(
    () =>
      hasFilters
        ? snapshot.components.filter((c) => matchingIds.has(c.id))
        : snapshot.components,
    [snapshot.components, hasFilters, matchingIds],
  )

  const dimmedComponents = useMemo(
    () =>
      hasFilters && !hideNonMatching
        ? snapshot.components.filter((c) => !matchingIds.has(c.id))
        : [],
    [snapshot.components, hasFilters, hideNonMatching, matchingIds],
  )

  const activeDependencies = useMemo(() => {
    if (!hasFilters) return snapshot.dependencies
    return effectiveTagFilteredDeps.filter(
      (d) => matchingIds.has(d.sourceId) && matchingIds.has(d.targetId),
    )
  }, [snapshot.dependencies, effectiveTagFilteredDeps, hasFilters, matchingIds])

  const visibleComponents = useMemo(
    () => (hideNonMatching ? activeComponents : snapshot.components),
    [snapshot.components, activeComponents, hideNonMatching],
  )

  const visibleDependencies = useMemo(
    () => (hideNonMatching ? activeDependencies : snapshot.dependencies),
    [snapshot.dependencies, activeDependencies, hideNonMatching],
  )

  const autoPositions = useMemo(
    () =>
      layoutFilteredMeshGraph({
        activeComponents,
        activeDependencies,
        dimmedComponents,
        affectedIds,
        options: {
          mode: layoutMode,
          focusNodeId,
          focusEdge,
        },
      }),
    [
      activeComponents,
      activeDependencies,
      dimmedComponents,
      affectedIds,
      layoutMode,
      focusNodeId,
      focusEdge,
    ],
  )

  const hasSavedManualPositions = useMemo(
    () =>
      Object.keys(dragPositions).length > 0 ||
      (!hasFilters &&
        visibleComponents.some((c) => c.posX != null && c.posY != null)),
    [dragPositions, hasFilters, visibleComponents],
  )

  const positions = useMemo(() => {
    const merged: Record<string, LayoutPosition> = {}
    for (const comp of visibleComponents) {
      const dragged = dragPositions[comp.id]
      if (dragged) {
        merged[comp.id] = dragged
      } else if (
        !hasFilters &&
        layoutMode !== 'focus' &&
        comp.posX !== undefined &&
        comp.posX !== null &&
        comp.posY !== undefined &&
        comp.posY !== null
      ) {
        merged[comp.id] = { x: comp.posX, y: comp.posY }
      } else {
        merged[comp.id] = autoPositions[comp.id] ?? { x: 0, y: 0 }
      }
    }
    return merged
  }, [visibleComponents, dragPositions, hasFilters, layoutMode, autoPositions])

  positionsRef.current = positions

  const existingTeams = useMemo(
    () =>
      Array.from(new Set(snapshot.components.map((c) => c.team))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [snapshot.components],
  )
  const manualNodeTags = useMemo(
    () =>
      snapshot.tags.filter(
        (t) => t.scope === 'node' && t.computedRule === null,
      ),
    [snapshot.tags],
  )
  const manualDepTags = useMemo(
    () =>
      snapshot.tags.filter(
        (t) => t.scope === 'dependency' && t.computedRule === null,
      ),
    [snapshot.tags],
  )

  const visibleEdgePairs = useMemo(() => {
    const seen = new Set<string>()
    const pairs: Array<{
      readonly key: string
      readonly sourceId: string
      readonly targetId: string
    }> = []
    for (const dep of activeDependencies) {
      const key = `${dep.sourceId}::${dep.targetId}`
      if (seen.has(key)) continue
      seen.add(key)
      pairs.push({ key, sourceId: dep.sourceId, targetId: dep.targetId })
    }
    return pairs
  }, [activeDependencies])

  const hasPinnedSelection = Boolean(pinnedNodeId || pinnedEdgeKey)
  const activePathNodeId = pinnedNodeId
    ? pinnedNodeId
    : pinnedEdgeKey
      ? null
      : hoveredNodeId
  const activePathEdgeKey = pinnedEdgeKey
    ? pinnedEdgeKey
    : pinnedNodeId
      ? null
      : hoveredEdgeId

  const hoverHighlight = useMemo(
    () =>
      computeHoverPathHighlight({
        edges: visibleEdgePairs,
        hoveredNodeId: activePathNodeId,
        hoveredEdgeKey: activePathEdgeKey,
      }),
    [visibleEdgePairs, activePathNodeId, activePathEdgeKey],
  )

  const pinnedComp = pinnedNodeId ? compById.get(pinnedNodeId) ?? null : null
  const pinnedEdgePair = useMemo(() => {
    if (!pinnedEdgeKey) return null
    const found = visibleEdgePairs.find((p) => p.key === pinnedEdgeKey)
    if (!found) return null
    const source = compById.get(found.sourceId)
    const target = compById.get(found.targetId)
    if (!source || !target) return null
    return {
      ...found,
      source,
      target,
      edgeSlugKey: `${source.slug}:${target.slug}`,
    }
  }, [pinnedEdgeKey, visibleEdgePairs, compById])

  const pinnedPathNodeIds = useMemo(() => {
    if (pinnedNodeId) {
      const hl = computeHoverPathHighlight({
        edges: visibleEdgePairs,
        hoveredNodeId: pinnedNodeId,
        hoveredEdgeKey: null,
      })
      return hl ? Array.from(hl.nodeIds) : [pinnedNodeId]
    }
    if (pinnedEdgePair) {
      const hl = computeHoverPathHighlight({
        edges: visibleEdgePairs,
        hoveredNodeId: null,
        hoveredEdgeKey: pinnedEdgePair.key,
      })
      return hl
        ? Array.from(hl.nodeIds)
        : [pinnedEdgePair.sourceId, pinnedEdgePair.targetId]
    }
    return [] as Array<string>
  }, [pinnedNodeId, pinnedEdgePair, visibleEdgePairs])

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
      const activeScheduledTagIds =
        snapshot.tagScheduleEval.activeTagIdsByComponent[comp.id] ?? []
      const mergedNodeTagIds = Array.from(
        new Set([
          ...comp.tagIds,
          ...activeScheduledTagIds,
          ...computedNodeTagIds,
        ]),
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
        } else if (impact.isProbeDown && search.events !== 'planned') {
          summaryHeadline = `${comp.name} is down`
          const err =
            comp.customFields['probe.result.error'] ??
            comp.customFields['checkin.message']
          const http = comp.customFields['probe.result.http_status']
          summarySubtext =
            typeof err === 'string' && err.trim()
              ? err.trim()
              : typeof http === 'number'
                ? `HTTP ${http}`
                : 'Reported down by probe'
        } else {
          const matchingPropagated = impact.propagatedImpacts.filter((imp) =>
            search.events === 'planned'
              ? imp.source.kind === 'event' &&
                imp.source.event.kind === 'planned_downtime'
              : search.events === 'active'
                ? !imp.isPlanned
                : !imp.isPlanned ||
                  (imp.source.kind === 'event' &&
                    imp.source.event.kind === 'planned_downtime'),
          )
          const relevantPropagated = matchingPropagated.reduce<
            (typeof matchingPropagated)[number] | undefined
          >(
            (best, cur) =>
              !best ||
              SEVERITY_META[cur.severity].rank >
                SEVERITY_META[best.severity].rank
                ? cur
                : best,
            undefined,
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
              directEdge?.impactDescription ||
              (relevantPropagated.source.kind === 'event'
                ? relevantPropagated.source.event.title
                : `${relevantPropagated.sourceComponentName} is down`)
            externalRef =
              relevantPropagated.source.kind === 'event'
                ? relevantPropagated.source.event.externalRef
                : null
          } else {
            const activeSched =
              snapshot.tagScheduleEval.activeSchedulesByComponent[comp.id]?.[0]
            if (activeSched) {
              summaryHeadline = activeSched.schedule.title
              summarySubtext =
                activeSched.minutesUntilEnd !== null
                  ? `Scheduled tag active · ends in ${formatMinutesCompact(activeSched.minutesUntilEnd)}`
                  : 'Scheduled tag active'
              externalRef = activeSched.schedule.externalRef
            } else {
              const reminderTrace = (
                activeComputedTags.nodeTracesByComponent[comp.id] ?? []
              ).find(
                (t) =>
                  t.scheduleMinutesUntilStart !== undefined &&
                  t.scheduleMinutesUntilStart !== null &&
                  t.scheduleMinutesUntilStart > 0,
              )
              if (reminderTrace) {
                summaryHeadline = reminderTrace.scheduleTitle
                  ? `In ${formatMinutesCompact(reminderTrace.scheduleMinutesUntilStart!)}: ${reminderTrace.scheduleTitle}`
                  : `${reminderTrace.tagName} (in ${formatMinutesCompact(reminderTrace.scheduleMinutesUntilStart!)})`
                summarySubtext =
                  reminderTrace.distance > 0
                    ? `← ${reminderTrace.sourceComponentName} (dist ${reminderTrace.distance})`
                    : 'Upcoming scheduled tag reminder'
              }
            }
          }
        }
      }

      const filterDimmed =
        !hideNonMatching && hasFilters && !matchingIds.has(comp.id)
      const hoverDimmed =
        hoverHighlight !== null && !hoverHighlight.nodeIds.has(comp.id)
      const isPathHighlighted =
        hoverHighlight !== null && hoverHighlight.nodeIds.has(comp.id)

      return {
        id: comp.id,
        type: 'component',
        position: { x: pos.x, y: pos.y },
        measured: measuredRef.current.get(comp.id),
        data: {
          component: comp,
          impact,
          nodeTags,
          problems: listProblems(comp, nodeTags),
          scheduledTagIds: activeScheduledTagIds,
          mixedStyle,
          graphFields,
          isSelected: pinnedNodeId === comp.id || search.selected === comp.slug,
          isPathHighlighted,
          dimmed: filterDimmed || hoverDimmed,
          canEditGraph: canEditLayout,
          isConnecting,
          onInspect: onFocusSlug,
          onAddFromNode: handleAddFromNode,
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
    snapshot.tagScheduleEval,
    activeComputed,
    activeComputedTags,
    pinnedNodeId,
    search.selected,
    search.events,
    hideNonMatching,
    hasFilters,
    matchingIds,
    hoverHighlight,
    canEditLayout,
    isConnecting,
    onFocusSlug,
    handleAddFromNode,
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

      const matchingDeps = hasDepTagFilter
        ? bundle.deps.filter(
            (d) =>
              d.tagIds.some((id) => selectedDepTagIdSet.has(id)) ||
              (activeComputedTags.depTagIdsByDependency[d.id] ?? []).some(
                (id) => selectedDepTagIdSet.has(id),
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

      const tagDimmed = hasDepTagFilter && matchingDeps.length === 0
      const filterDimmed =
        tagDimmed ||
        (!hideNonMatching &&
          hasFilters &&
          (!matchingIds.has(bundle.sourceId) ||
            !matchingIds.has(bundle.targetId)))
      const hoverDimmed =
        hoverHighlight !== null && !hoverHighlight.edgeKeys.has(key)
      const isPathHighlighted =
        hoverHighlight !== null && hoverHighlight.edgeKeys.has(key)
      const dimmed = filterDimmed || hoverDimmed

      const srcComp = compById.get(bundle.sourceId)
      const tgtComp = compById.get(bundle.targetId)
      const edgeSlugKey = `${srcComp?.slug ?? bundle.sourceId}:${tgtComp?.slug ?? bundle.targetId}`
      const isHovered = hoveredEdgeId === key
      const isSelected = pinnedEdgeKey === key || search.edge === edgeSlugKey

      result.push({
        id: key,
        source: bundle.sourceId,
        target: bundle.targetId,
        sourceHandle: isReverse ? 'left-source' : 'right-source',
        targetHandle: isReverse ? 'right-target' : 'left-target',
        type: 'impact',
        zIndex: isSelected ? 20 : isHovered ? 15 : isPathHighlighted ? 10 : 0,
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
          isPathHighlighted,
          dimmed,
          eventFilter: search.events,
          onInspect: handleInspectEdge,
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
    hasDepTagFilter,
    selectedDepTagIdSet,
    hideNonMatching,
    hasFilters,
    matchingIds,
    hoveredEdgeId,
    pinnedEdgeKey,
    hoverHighlight,
    search.edge,
    search.events,
    handleInspectEdge,
  ])

  const activeNodeIds = useMemo(
    () => activeComponents.map((c) => c.id),
    [activeComponents],
  )
  const fitKey = `${snapshot.graph.id}:${layoutVersion}:${search.display}:${search.mode}:${search.events}:${search.depTag}:${activeNodeIds.join(',')}`

  const quickDialogs = (
    <>
      <QuickAddNodeDialog
        request={quickAddRequest}
        graphId={snapshot.graph.id}
        mesh={snapshot.mesh}
        graphs={snapshot.graphs}
        existingTeams={existingTeams}
        manualNodeTags={manualNodeTags}
        manualDepTags={manualDepTags}
        customFields={snapshot.customFields}
        canManageFieldDefs={canEditLayout}
        onFieldDefsChanged={onMutated}
        onClose={() => setQuickAddRequest(null)}
        onCreated={async ({ componentId, position }) => {
          setDragPositions((prev) => ({ ...prev, [componentId]: position }))
          await onMutated?.()
        }}
      />
      <QuickConnectEdgeDialog
        request={quickConnectRequest}
        existingDependencies={snapshot.dependencies}
        manualDepTags={manualDepTags}
        customFields={snapshot.customFields}
        canManageFieldDefs={canEditLayout}
        onFieldDefsChanged={onMutated}
        onClose={() => setQuickConnectRequest(null)}
        onCreated={async () => {
          await onMutated?.()
        }}
      />
    </>
  )

  if (snapshot.components.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm text-muted-foreground">
          No components in this graph yet.
        </p>
        {canEditLayout && (
          <Button size="sm" className="gap-1.5" onClick={handleAddStandaloneNode}>
            <Plus className="h-4 w-4" />
            Add First Node
          </Button>
        )}
        {quickDialogs}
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
        {quickDialogs}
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
        onInit={(instance) => {
          rfInstanceRef.current = instance
        }}
        fitView
        fitViewOptions={{ padding: fitPadding(), maxZoom: 1.15 }}
        minZoom={0.1}
        maxZoom={1.8}
        nodesDraggable
        nodesConnectable={canEditLayout}
        connectionMode={ConnectionMode.Loose}
        connectionRadius={36}
        connectionLineStyle={{
          stroke: 'var(--primary)',
          strokeWidth: 2,
          strokeDasharray: '6 4',
        }}
        isValidConnection={(c) => c.source !== c.target}
        onConnectStart={handleConnectStart}
        onConnect={handleConnect}
        onConnectEnd={handleConnectEnd}
        onNodesChange={(changes) => {
          let changed = false
          const nextPatch: Record<string, LayoutPosition> = {}
          for (const ch of changes) {
            if (ch.type === 'position' && ch.position) {
              nextPatch[ch.id] = ch.position
              changed = true
            }
            if (ch.type === 'dimensions' && ch.dimensions) {
              measuredRef.current.set(ch.id, ch.dimensions)
            }
          }
          if (changed) {
            setDragPositions((prev) => ({ ...prev, ...nextPatch }))
          }
        }}
        onNodeDragStop={(_evt, node) => {
          const rounded = {
            x: Math.round(node.position.x),
            y: Math.round(node.position.y),
          }
          setDragPositions((prev) => ({ ...prev, [node.id]: rounded }))
          if (canEditLayout) {
            void saveComponentPositionsFn({
              data: {
                graphId: snapshot.graph.id,
                positions: [
                  { componentId: node.id, x: rounded.x, y: rounded.y },
                ],
              },
            })
          }
        }}
        onPaneClick={() => {
          setPinnedNodeId(null)
          setPinnedEdgeKey(null)
        }}
        onNodeClick={(_evt, node) => {
          setPinnedEdgeKey(null)
          setPinnedNodeId((prev) => (prev === node.id ? null : node.id))
        }}
        onNodeDoubleClick={(_evt, node) => {
          const slug = node.data?.component.slug
          if (slug) onFocusSlug(slug)
        }}
        onEdgeClick={(_evt, edge) => {
          setPinnedNodeId(null)
          setPinnedEdgeKey((prev) => (prev === edge.id ? null : edge.id))
        }}
        onEdgeDoubleClick={(_evt, edge) => {
          const edgeSlugKey = edge.data?.edgeSlugKey
          if (edgeSlugKey) {
            setPinnedNodeId(null)
            setPinnedEdgeKey(edge.id)
            handleInspectEdge(edgeSlugKey)
          }
        }}
      >
        <AutoFitView
          fitKey={fitKey}
          focusNodeIds={hasFilters ? activeNodeIds : undefined}
        />
        <FitRegionController request={fitRegionRequest} />
        <Background gap={22} size={1} color="var(--border)" />
        <Controls
          showInteractive={false}
          fitViewOptions={{ padding: fitPadding(), maxZoom: 1.15 }}
        />
        {(pinnedComp || pinnedEdgePair) && (
          <Panel
            position="top-left"
            className="pointer-events-auto !top-12 flex max-w-[calc(100%-1.875rem)] items-center gap-1.5 side:!top-0 side:max-w-[calc(100%-11rem)] rounded-lg border bg-card/95 px-2.5 py-1.5 text-xs shadow-sm backdrop-blur-xs"
          >
            <span className="text-muted-foreground">Path:</span>
            <span className="min-w-0 max-w-56 truncate font-semibold text-foreground">
              {pinnedComp
                ? pinnedComp.name
                : `${pinnedEdgePair!.source.name} → ${pinnedEdgePair!.target.name}`}
            </span>
            <button
              type="button"
              onClick={() => handleZoomToSelection(pinnedPathNodeIds)}
              className="hidden items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent sm:inline-flex"
              title={`Zoom viewport to fit the ${pinnedPathNodeIds.length} nodes on this path`}
            >
              <Crosshair className="h-3 w-3" />
              Center
            </button>
            <button
              type="button"
              onClick={() => {
                if (pinnedComp) {
                  handleFocusOnNode(pinnedComp.id, pinnedPathNodeIds)
                } else if (pinnedEdgePair) {
                  handleFocusOnEdge(pinnedEdgePair, pinnedPathNodeIds)
                }
              }}
              className={cn(
                // On a phone the toolbar above has Center and Focus.
                'hidden items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors sm:inline-flex',
                layoutMode === 'focus' &&
                  ((pinnedComp && focusNodeId === pinnedComp.id) ||
                    (pinnedEdgePair &&
                      focusEdge?.sourceId === pinnedEdgePair.sourceId &&
                      focusEdge?.targetId === pinnedEdgePair.targetId))
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-foreground hover:bg-accent',
              )}
              title="Arrange upstream on the left and downstream on the right"
            >
              <Maximize2 className="h-3 w-3" />
              Focus
            </button>
            <button
              type="button"
              onClick={() => {
                if (pinnedComp) {
                  onFocusSlug(pinnedComp.slug)
                } else if (pinnedEdgePair) {
                  onSelectEdge(pinnedEdgePair.edgeSlugKey)
                }
              }}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded bg-primary/10 px-2.5 text-[11px] font-medium text-primary hover:bg-primary/20 sm:h-auto sm:px-1.5 sm:py-0.5"
              title={
                pinnedComp
                  ? `Show what ${pinnedComp.name} needs and what needs it`
                  : 'Open edge details & edit'
              }
            >
              {pinnedComp ? <Network className="h-3 w-3" /> : <Search className="h-3 w-3" />}
              {pinnedComp ? 'Neighbours' : 'Details'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPinnedNodeId(null)
                setPinnedEdgeKey(null)
              }}
              className="ml-0.5 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Clear pinned path"
              title="Clear selection"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </Panel>
        )}

        {/* View, layout and focus toolbar: a column on a wide screen */}
        <Panel
          position="top-right"
          className="pointer-events-auto flex flex-wrap items-center gap-0.5 rounded-lg border bg-card/95 p-1 text-xs shadow-sm backdrop-blur-xs side:w-34 side:flex-col side:flex-nowrap side:[&>button]:w-full side:[&>button]:justify-start"
        >
          {canEditLayout && (
            <>
              <button
                type="button"
                onClick={handleAddStandaloneNode}
                title="Add a new node to this graph"
                className="inline-flex h-7 items-center gap-1 rounded-md bg-primary/10 px-2 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
              >
                <Plus className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Node</span>
              </button>
              <ToolbarSeparator />
            </>
          )}

          <ViewOptions
            view={search}
            depTags={snapshot.tags.filter((t) => t.scope === 'dependency')}
            onChange={onViewChange}
          />
          <ToolbarSeparator />

          {(
            [
              { mode: 'dagre-lr', label: 'Flow', icon: Workflow, title: 'Auto-layout dependency flow' },
              { mode: 'grid', label: 'Teams', icon: LayoutGrid, title: 'Group into columns by team' },
            ] as const
          ).map((item) => {
            const Icon = item.icon
            const active = layoutMode === item.mode
            return (
              <button
                key={item.mode}
                type="button"
                onClick={() => handleApplyRelayout(item.mode)}
                title={item.title}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                <Icon className="h-3 w-3" />
                <span className="hidden sm:inline">{item.label}</span>
              </button>
            )
          })}

          <ToolbarSeparator />

          <button
            type="button"
            disabled={!hasPinnedSelection}
            onClick={() => handleZoomToSelection(pinnedPathNodeIds)}
            title={
              hasPinnedSelection
                ? `Zoom viewport to selected path (${pinnedPathNodeIds.length} nodes)`
                : 'Click a node or edge first to center the view on its path'
            }
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Crosshair className="h-3 w-3" />
            <span className="hidden sm:inline">Center</span>
          </button>

          <button
            type="button"
            disabled={!hasPinnedSelection}
            onClick={() => {
              if (pinnedComp) {
                handleFocusOnNode(pinnedComp.id, pinnedPathNodeIds)
              } else if (pinnedEdgePair) {
                handleFocusOnEdge(pinnedEdgePair, pinnedPathNodeIds)
              }
            }}
            title={
              pinnedComp
                ? `Rearrange the graph around ${pinnedComp.name} (upstream left, downstream right)`
                : pinnedEdgePair
                  ? `Rearrange the graph around ${pinnedEdgePair.source.name} → ${pinnedEdgePair.target.name}`
                  : 'Click a node or edge first to rearrange the graph around it'
            }
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              layoutMode === 'focus'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <Maximize2 className="h-3 w-3" />
            <span className="hidden sm:inline">Focus</span>
          </button>

          {hasSavedManualPositions && layoutMode !== 'focus' && (
            <button
              type="button"
              onClick={() =>
                handleApplyRelayout(
                  layoutMode === 'dagre-tb' ? 'dagre-lr' : layoutMode,
                )
              }
              title="Reset custom dragged node positions to auto-layout"
              className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
        </Panel>
        <Panel
          position="bottom-right"
          className="pointer-events-auto hidden rounded-lg border bg-card/95 px-3 py-1.5 text-xs shadow-xs backdrop-blur-xs sm:block side:w-34 side:px-2 side:text-[11px] side:[@media(max-height:36rem)]:hidden"
        >
          <div className="flex flex-wrap items-center gap-3 side:flex-col side:items-start side:gap-1.5">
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
              <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/50" />
              <span className="text-muted-foreground">Operational</span>
            </span>
          </div>
        </Panel>
      </ReactFlow>
      {quickDialogs}
    </div>
  )
}
