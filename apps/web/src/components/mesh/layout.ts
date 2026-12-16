import dagre from '@dagrejs/dagre'
import type {
  ComponentItem,
  DependencyItem,
  GraphLayoutMode,
} from '@/domain/schema'

export const COMPACT_NODE_WIDTH = 184
export const COMPACT_NODE_HEIGHT = 48

export const AFFECTED_NODE_WIDTH = 276
export const AFFECTED_NODE_HEIGHT = 140

export interface LayoutPosition {
  readonly x: number
  readonly y: number
}

export interface LayoutOptions {
  readonly mode?: GraphLayoutMode
  readonly focusNodeId?: string | null
  readonly focusEdge?: { readonly sourceId: string; readonly targetId: string } | null
}

function nodeSize(id: string, affectedIds: ReadonlySet<string>) {
  const isAffected = affectedIds.has(id)
  return {
    width: isAffected ? AFFECTED_NODE_WIDTH : COMPACT_NODE_WIDTH,
    height: isAffected ? AFFECTED_NODE_HEIGHT : COMPACT_NODE_HEIGHT,
  }
}

function layoutDagre(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
  rankdir: 'LR' | 'TB',
): Record<string, LayoutPosition> {
  const graph = new dagre.graphlib.Graph()
  graph.setDefaultEdgeLabel(() => ({}))
  graph.setGraph({
    rankdir,
    nodesep: rankdir === 'LR' ? 46 : 64,
    ranksep: rankdir === 'LR' ? 210 : 120,
    marginx: 36,
    marginy: 36,
  })

  for (const comp of components) {
    const { width, height } = nodeSize(comp.id, affectedIds)
    graph.setNode(comp.id, { width, height })
  }

  const componentById = new Map(components.map((c) => [c.id, c]))
  const addedLayoutPairs = new Set<string>()
  for (const dep of dependencies) {
    const src = componentById.get(dep.sourceId)
    const tgt = componentById.get(dep.targetId)
    if (!src || !tgt) continue
    const [fromId, toId] =
      src.tier <= tgt.tier
        ? [dep.sourceId, dep.targetId]
        : [dep.targetId, dep.sourceId]
    const pairKey = `${fromId}::${toId}`
    if (addedLayoutPairs.has(pairKey)) continue
    addedLayoutPairs.add(pairKey)
    graph.setEdge(fromId, toId)
  }

  dagre.layout(graph)

  const positions: Record<string, LayoutPosition> = {}
  for (const comp of components) {
    const { width, height } = nodeSize(comp.id, affectedIds)
    const node = graph.node(comp.id)
    if (node) {
      positions[comp.id] = {
        x: Math.round(node.x - width / 2),
        y: Math.round(node.y - height / 2),
      }
    } else {
      positions[comp.id] = { x: 0, y: 0 }
    }
  }
  return positions
}

function layoutRadial(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
): Record<string, LayoutPosition> {
  if (components.length === 0) return {}

  const compSet = new Set(components.map((c) => c.id))
  const inDegree = new Map<string, number>()
  const adj = new Map<string, Array<string>>()
  for (const c of components) {
    inDegree.set(c.id, 0)
    adj.set(c.id, [])
  }
  for (const dep of dependencies) {
    if (!compSet.has(dep.sourceId) || !compSet.has(dep.targetId)) continue
    inDegree.set(dep.targetId, (inDegree.get(dep.targetId) ?? 0) + 1)
    adj.get(dep.sourceId)!.push(dep.targetId)
  }

  // BFS depth starting from root nodes (in-degree 0), or lowest-tier nodes if cyclic
  const depth = new Map<string, number>()
  const roots = components
    .filter((c) => (inDegree.get(c.id) ?? 0) === 0)
    .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name))
  const seeds =
    roots.length > 0
      ? roots
      : [...components].sort(
          (a, b) => a.tier - b.tier || a.name.localeCompare(b.name),
        ).slice(0, 1)

  const queue: Array<string> = []
  for (const r of seeds) {
    depth.set(r.id, 0)
    queue.push(r.id)
  }
  while (queue.length > 0) {
    const curr = queue.shift()!
    const d = depth.get(curr)!
    for (const next of adj.get(curr) ?? []) {
      if (!depth.has(next)) {
        depth.set(next, d + 1)
        queue.push(next)
      }
    }
  }
  // Place any disconnected nodes on the outermost ring
  const maxSeen = Math.max(0, ...Array.from(depth.values()))
  for (const c of components) {
    if (!depth.has(c.id)) depth.set(c.id, maxSeen + 1)
  }

  const rings = new Map<number, Array<ComponentItem>>()
  for (const c of components) {
    const r = depth.get(c.id) ?? 0
    const list = rings.get(r) ?? []
    list.push(c)
    rings.set(r, list)
  }

  const positions: Record<string, LayoutPosition> = {}
  const sortedRingKeys = Array.from(rings.keys()).sort((a, b) => a - b)

  for (const ringIdx of sortedRingKeys) {
    const nodes = rings
      .get(ringIdx)!
      .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name))

    if (ringIdx === 0 && nodes.length === 1) {
      const { width, height } = nodeSize(nodes[0]!.id, affectedIds)
      positions[nodes[0]!.id] = {
        x: Math.round(-width / 2),
        y: Math.round(-height / 2),
      }
      continue
    }

    const baseRadius = ringIdx === 0 ? 180 : 210 + ringIdx * 240
    // Ensure enough circumference so nodes on the same ring don't overlap
    const minRadiusForCount = (nodes.length * 230) / (2 * Math.PI)
    const radius = Math.max(baseRadius, minRadiusForCount)

    nodes.forEach((comp, idx) => {
      const angle = (idx / nodes.length) * Math.PI * 2 - Math.PI / 2
      const { width, height } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: Math.round(Math.cos(angle) * radius - width / 2),
        y: Math.round(Math.sin(angle) * radius - height / 2),
      }
    })
  }

  return positions
}

function layoutByTeam(
  components: ReadonlyArray<ComponentItem>,
  affectedIds: ReadonlySet<string>,
): Record<string, LayoutPosition> {
  const byTeam = new Map<string, Array<ComponentItem>>()
  for (const comp of components) {
    const list = byTeam.get(comp.team) ?? []
    list.push(comp)
    byTeam.set(comp.team, list)
  }

  const teams = Array.from(byTeam.keys()).sort((a, b) => a.localeCompare(b))
  const positions: Record<string, LayoutPosition> = {}
  const colStep = 320
  const rowGap = 28

  teams.forEach((team, colIdx) => {
    const list = byTeam
      .get(team)!
      .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name))
    let yCursor = 0
    for (const comp of list) {
      const { height } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: colIdx * colStep,
        y: yCursor,
      }
      yCursor += height + rowGap
    }
  })

  return positions
}

/**
 * Butterfly / Focus layout centered on `focusNodeId`:
 * - Upstream ancestors fan out to the LEFT by shortest reverse hop distance (-1, -2, ...)
 * - Focus node sits at the CENTER (x = 0, y centered around 0)
 * - Downstream descendants fan out to the RIGHT by shortest forward hop distance (+1, +2, ...)
 * - Unrelated nodes are tucked neatly into rows below the focused path
 */
function layoutFocusedOnNode(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
  focusNodeId: string,
): Record<string, LayoutPosition> {
  const compSet = new Set(components.map((c) => c.id))
  if (!compSet.has(focusNodeId)) {
    return layoutDagre(components, dependencies, affectedIds, 'LR')
  }

  const forward = new Map<string, Array<string>>()
  const reverse = new Map<string, Array<string>>()
  for (const dep of dependencies) {
    if (!compSet.has(dep.sourceId) || !compSet.has(dep.targetId)) continue
    const f = forward.get(dep.sourceId) ?? []
    f.push(dep.targetId)
    forward.set(dep.sourceId, f)

    const r = reverse.get(dep.targetId) ?? []
    r.push(dep.sourceId)
    reverse.set(dep.targetId, r)
  }

  const bfsDist = (adj: ReadonlyMap<string, ReadonlyArray<string>>) => {
    const dist = new Map<string, number>([[focusNodeId, 0]])
    const q: Array<string> = [focusNodeId]
    while (q.length > 0) {
      const curr = q.shift()!
      const d = dist.get(curr)!
      for (const next of adj.get(curr) ?? []) {
        if (!dist.has(next)) {
          dist.set(next, d + 1)
          q.push(next)
        }
      }
    }
    return dist
  }

  const upDist = bfsDist(reverse)
  const downDist = bfsDist(forward)

  // Assign each component to a signed column: negative = upstream (left), 0 = focus, positive = downstream (right)
  const columns = new Map<number, Array<ComponentItem>>()
  const unrelated: Array<ComponentItem> = []

  for (const comp of components) {
    if (comp.id === focusNodeId) {
      columns.set(0, [comp])
      continue
    }
    const u = upDist.get(comp.id)
    const d = downDist.get(comp.id)
    if (u !== undefined && d !== undefined) {
      const col = u <= d ? -u : d
      const list = columns.get(col) ?? []
      list.push(comp)
      columns.set(col, list)
    } else if (u !== undefined) {
      const list = columns.get(-u) ?? []
      list.push(comp)
      columns.set(-u, list)
    } else if (d !== undefined) {
      const list = columns.get(d) ?? []
      list.push(comp)
      columns.set(d, list)
    } else {
      unrelated.push(comp)
    }
  }

  const positions: Record<string, LayoutPosition> = {}
  const colStep = 330
  const rowGap = 32
  let maxPathBottom = 100

  for (const [col, list] of columns.entries()) {
    list.sort((a, b) => a.name.localeCompare(b.name))
    const heights = list.map((c) => nodeSize(c.id, affectedIds).height)
    const totalHeight =
      heights.reduce((sum, h) => sum + h, 0) +
      Math.max(0, list.length - 1) * rowGap
    let yCursor = Math.round(-totalHeight / 2)

    list.forEach((comp) => {
      const { width, height } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: Math.round(col * colStep - width / 2),
        y: yCursor,
      }
      yCursor += height + rowGap
      if (yCursor > maxPathBottom) maxPathBottom = yCursor
    })
  }

  if (unrelated.length > 0) {
    unrelated.sort((a, b) => a.name.localeCompare(b.name))
    const perRow = Math.max(4, Math.min(7, Math.ceil(Math.sqrt(unrelated.length))))
    const cellW = 220
    const rowStep = 96
    const baseY = Math.round(maxPathBottom + 150)

    unrelated.forEach((comp, idx) => {
      const row = Math.floor(idx / perRow)
      const col = idx % perRow
      const rowCount = Math.min(perRow, unrelated.length - row * perRow)
      const rowWidth = rowCount * cellW
      const { width } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: Math.round(col * cellW - rowWidth / 2 + (cellW - width) / 2),
        y: baseY + row * rowStep,
      }
    })
  }

  return positions
}

function layoutFocusedOnEdge(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
  focusEdge: { readonly sourceId: string; readonly targetId: string },
): Record<string, LayoutPosition> {
  const compSet = new Set(components.map((c) => c.id))
  if (!compSet.has(focusEdge.sourceId) || !compSet.has(focusEdge.targetId)) {
    return layoutDagre(components, dependencies, affectedIds, 'LR')
  }

  const forward = new Map<string, Array<string>>()
  const reverse = new Map<string, Array<string>>()
  for (const dep of dependencies) {
    if (!compSet.has(dep.sourceId) || !compSet.has(dep.targetId)) continue
    const f = forward.get(dep.sourceId) ?? []
    f.push(dep.targetId)
    forward.set(dep.sourceId, f)

    const r = reverse.get(dep.targetId) ?? []
    r.push(dep.sourceId)
    reverse.set(dep.targetId, r)
  }

  const bfsFrom = (
    startId: string,
    adj: ReadonlyMap<string, ReadonlyArray<string>>,
  ) => {
    const dist = new Map<string, number>([[startId, 0]])
    const q: Array<string> = [startId]
    while (q.length > 0) {
      const curr = q.shift()!
      const d = dist.get(curr)!
      for (const next of adj.get(curr) ?? []) {
        if (!dist.has(next)) {
          dist.set(next, d + 1)
          q.push(next)
        }
      }
    }
    return dist
  }

  const upDist = bfsFrom(focusEdge.sourceId, reverse)
  const downDist = bfsFrom(focusEdge.targetId, forward)

  // Signed columns: sourceId at -0.5, upstream at -1.5, -2.5..., targetId at +0.5, downstream at +1.5, +2.5...
  const columns = new Map<number, Array<ComponentItem>>()
  const unrelated: Array<ComponentItem> = []

  for (const comp of components) {
    if (comp.id === focusEdge.sourceId) {
      const list = columns.get(-0.5) ?? []
      list.push(comp)
      columns.set(-0.5, list)
      continue
    }
    if (comp.id === focusEdge.targetId) {
      const list = columns.get(0.5) ?? []
      list.push(comp)
      columns.set(0.5, list)
      continue
    }
    const u = upDist.get(comp.id)
    const d = downDist.get(comp.id)
    if (u !== undefined && d !== undefined) {
      const col = u <= d ? -(u + 0.5) : d + 0.5
      const list = columns.get(col) ?? []
      list.push(comp)
      columns.set(col, list)
    } else if (u !== undefined) {
      const list = columns.get(-(u + 0.5)) ?? []
      list.push(comp)
      columns.set(-(u + 0.5), list)
    } else if (d !== undefined) {
      const list = columns.get(d + 0.5) ?? []
      list.push(comp)
      columns.set(d + 0.5, list)
    } else {
      unrelated.push(comp)
    }
  }

  const positions: Record<string, LayoutPosition> = {}
  const colStep = 330
  const rowGap = 32
  let maxPathBottom = 100

  for (const [col, list] of columns.entries()) {
    list.sort((a, b) => a.name.localeCompare(b.name))
    const heights = list.map((c) => nodeSize(c.id, affectedIds).height)
    const totalHeight =
      heights.reduce((sum, h) => sum + h, 0) +
      Math.max(0, list.length - 1) * rowGap
    let yCursor = Math.round(-totalHeight / 2)

    list.forEach((comp) => {
      const { width, height } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: Math.round(col * colStep - width / 2),
        y: yCursor,
      }
      yCursor += height + rowGap
      if (yCursor > maxPathBottom) maxPathBottom = yCursor
    })
  }

  if (unrelated.length > 0) {
    unrelated.sort((a, b) => a.name.localeCompare(b.name))
    const perRow = Math.max(4, Math.min(7, Math.ceil(Math.sqrt(unrelated.length))))
    const cellW = 220
    const rowStep = 96
    const baseY = Math.round(maxPathBottom + 150)

    unrelated.forEach((comp, idx) => {
      const row = Math.floor(idx / perRow)
      const col = idx % perRow
      const rowCount = Math.min(perRow, unrelated.length - row * perRow)
      const rowWidth = rowCount * cellW
      const { width } = nodeSize(comp.id, affectedIds)
      positions[comp.id] = {
        x: Math.round(col * cellW - rowWidth / 2 + (cellW - width) / 2),
        y: baseY + row * rowStep,
      }
    })
  }

  return positions
}

export function layoutMeshGraph(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
  options?: LayoutOptions,
): Readonly<Record<string, LayoutPosition>> {
  const mode = options?.mode ?? 'dagre-lr'
  switch (mode) {
    case 'radial':
      return layoutRadial(components, dependencies, affectedIds)
    case 'grid':
      return layoutByTeam(components, affectedIds)
    case 'focus':
      if (options?.focusEdge) {
        return layoutFocusedOnEdge(
          components,
          dependencies,
          affectedIds,
          options.focusEdge,
        )
      }
      return options?.focusNodeId
        ? layoutFocusedOnNode(
            components,
            dependencies,
            affectedIds,
            options.focusNodeId,
          )
        : layoutDagre(components, dependencies, affectedIds, 'LR')
    case 'dagre-tb':
    case 'dagre-lr':
    default:
      return layoutDagre(components, dependencies, affectedIds, 'LR')
  }
}

/**
 * Lay out ONLY the active (non-filtered) components and active dependencies.
 * Any filtered-out (dimmed) components still shown on the canvas are placed in a
 * tidy shelf below the active layout so they never distort active node ranking or spacing.
 */
export function layoutFilteredMeshGraph(params: {
  readonly activeComponents: ReadonlyArray<ComponentItem>
  readonly activeDependencies: ReadonlyArray<DependencyItem>
  readonly dimmedComponents: ReadonlyArray<ComponentItem>
  readonly affectedIds: ReadonlySet<string>
  readonly options?: LayoutOptions
}): Readonly<Record<string, LayoutPosition>> {
  const {
    activeComponents,
    activeDependencies,
    dimmedComponents,
    affectedIds,
    options,
  } = params

  const activePositions =
    activeComponents.length > 0
      ? layoutMeshGraph(
          activeComponents,
          activeDependencies,
          affectedIds,
          options,
        )
      : {}

  if (dimmedComponents.length === 0) {
    return activePositions
  }

  const positions: Record<string, LayoutPosition> = { ...activePositions }

  let minActiveX = 36
  let maxActiveY = 0
  if (activeComponents.length > 0) {
    minActiveX = Infinity
    maxActiveY = -Infinity
    for (const comp of activeComponents) {
      const pos = activePositions[comp.id]
      if (!pos) continue
      const { height } = nodeSize(comp.id, affectedIds)
      if (pos.x < minActiveX) minActiveX = pos.x
      if (pos.y + height > maxActiveY) maxActiveY = pos.y + height
    }
    if (!Number.isFinite(minActiveX)) minActiveX = 36
    if (!Number.isFinite(maxActiveY)) maxActiveY = 0
  }

  const sortedDimmed = [...dimmedComponents].sort((a, b) =>
    a.team === b.team
      ? a.name.localeCompare(b.name)
      : a.team.localeCompare(b.team),
  )
  const cols = Math.min(6, Math.max(3, Math.ceil(Math.sqrt(sortedDimmed.length))))
  const startY = activeComponents.length > 0 ? Math.round(maxActiveY + 140) : 36
  const colWidth = COMPACT_NODE_WIDTH + 48
  const rowHeight = COMPACT_NODE_HEIGHT + 44

  for (let i = 0; i < sortedDimmed.length; i++) {
    const comp = sortedDimmed[i]!
    const col = i % cols
    const row = Math.floor(i / cols)
    positions[comp.id] = {
      x: Math.round(minActiveX + col * colWidth),
      y: Math.round(startY + row * rowHeight),
    }
  }

  return positions
}

export type NeighborSide = 'upstream' | 'downstream'

/**
 * Given a drag started from `fromNodeId`'s `fromHandleId` and dropped onto `toNodeId`,
 * determine the logical dependency direction (`sourceId -> targetId`).
 * Left-side handles represent upstream providers feeding INTO `fromNodeId` (so `toNodeId -> fromNodeId`).
 * Right-side handles represent downstream consumers depending ON `fromNodeId` (so `fromNodeId -> toNodeId`).
 */
export function resolveConnectionDirection(
  fromNodeId: string,
  fromHandleId: string | null | undefined,
  toNodeId: string,
): { readonly sourceId: string; readonly targetId: string } {
  const isLeftHandle =
    fromHandleId === 'add-left' ||
    fromHandleId === 'left-source' ||
    fromHandleId === 'left-target'
  return isLeftHandle
    ? { sourceId: toNodeId, targetId: fromNodeId }
    : { sourceId: fromNodeId, targetId: toNodeId }
}

/**
 * Compute a clean non-overlapping canvas position to the left (upstream) or right (downstream)
 * of `anchorPosition`, fanning vertically if sibling nodes already occupy that slot.
 */
export function computeNeighborNodePosition(
  anchorPosition: LayoutPosition,
  side: NeighborSide,
  existingPositions: ReadonlyArray<LayoutPosition>,
): LayoutPosition {
  const dx = side === 'upstream' ? -300 : 300
  const baseX = Math.round(anchorPosition.x + dx)
  const baseY = Math.round(anchorPosition.y)

  const overlaps = (x: number, y: number) =>
    existingPositions.some(
      (p) => Math.abs(p.x - x) < 170 && Math.abs(p.y - y) < 76,
    )

  if (!overlaps(baseX, baseY)) {
    return { x: baseX, y: baseY }
  }

  for (let step = 1; step <= 24; step++) {
    const offset = step * 104
    if (!overlaps(baseX, baseY + offset)) {
      return { x: baseX, y: baseY + offset }
    }
    if (!overlaps(baseX, baseY - offset)) {
      return { x: baseX, y: baseY - offset }
    }
  }

  return { x: baseX, y: baseY + 104 }
}
