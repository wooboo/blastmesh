export interface DirectedEdgePair {
  readonly key: string
  readonly sourceId: string
  readonly targetId: string
}

export interface HoverPathHighlight {
  readonly nodeIds: ReadonlySet<string>
  readonly edgeKeys: ReadonlySet<string>
}

function collectReachable(
  startId: string,
  adjacency: ReadonlyMap<string, ReadonlyArray<string>>,
): Set<string> {
  const visited = new Set<string>([startId])
  const queue: Array<string> = [startId]
  while (queue.length > 0) {
    const curr = queue.shift()!
    for (const next of adjacency.get(curr) ?? []) {
      if (!visited.has(next)) {
        visited.add(next)
        queue.push(next)
      }
    }
  }
  return visited
}

/**
 * Computes the full start-to-end dependency path(s) passing through a hovered
 * node or a hovered directed edge bundle:
 *
 * - Hovering node `N`:
 *   - All upstream ancestors reaching `N` (reverse BFS from `N`)
 *   - All downstream descendants reachable from `N` (forward BFS from `N`)
 *   - Every directed edge `(u -> v)` where `v ∈ ancestors(N)` (path into `N`)
 *     OR `u ∈ descendants(N)` (path out of `N`). Side branches and bypass edges
 *     that do not pass through `N` remain excluded.
 *
 * - Hovering directed edge `(S -> T)`:
 *   - All upstream ancestors reaching `S` (including `S`)
 *   - All downstream descendants reachable from `T` (including `T`)
 *   - The hovered edge `(S -> T)` itself plus every edge leading into `S`
 *     (`v ∈ ancestors(S)`) or flowing out of `T` (`u ∈ descendants(T)`).
 */
export function computeHoverPathHighlight(params: {
  readonly edges: ReadonlyArray<DirectedEdgePair>
  readonly hoveredNodeId: string | null
  readonly hoveredEdgeKey: string | null
}): HoverPathHighlight | null {
  const { edges, hoveredNodeId, hoveredEdgeKey } = params
  if (!hoveredNodeId && !hoveredEdgeKey) return null

  const forward = new Map<string, Array<string>>()
  const reverse = new Map<string, Array<string>>()
  const edgeByKey = new Map<string, DirectedEdgePair>()

  for (const e of edges) {
    edgeByKey.set(e.key, e)
    const fwd = forward.get(e.sourceId) ?? []
    fwd.push(e.targetId)
    forward.set(e.sourceId, fwd)

    const rev = reverse.get(e.targetId) ?? []
    rev.push(e.sourceId)
    reverse.set(e.targetId, rev)
  }

  let upstreamNodes: Set<string>
  let downstreamNodes: Set<string>
  const edgeKeys = new Set<string>()

  if (hoveredNodeId) {
    upstreamNodes = collectReachable(hoveredNodeId, reverse)
    downstreamNodes = collectReachable(hoveredNodeId, forward)
  } else {
    const hoveredEdge = hoveredEdgeKey ? edgeByKey.get(hoveredEdgeKey) : undefined
    if (!hoveredEdge) return null
    upstreamNodes = collectReachable(hoveredEdge.sourceId, reverse)
    downstreamNodes = collectReachable(hoveredEdge.targetId, forward)
    edgeKeys.add(hoveredEdge.key)
  }

  const nodeIds = new Set<string>([...upstreamNodes, ...downstreamNodes])

  for (const e of edges) {
    if (upstreamNodes.has(e.targetId) || downstreamNodes.has(e.sourceId)) {
      edgeKeys.add(e.key)
    }
  }

  return { nodeIds, edgeKeys }
}
