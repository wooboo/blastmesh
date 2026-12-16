import dagre from '@dagrejs/dagre'
import type { ComponentItem, DependencyItem } from '@/domain/schema'

export const COMPACT_NODE_WIDTH = 176
export const COMPACT_NODE_HEIGHT = 44

export const AFFECTED_NODE_WIDTH = 272
export const AFFECTED_NODE_HEIGHT = 136

export interface LayoutPosition {
  readonly x: number
  readonly y: number
}

export function layoutMeshGraph(
  components: ReadonlyArray<ComponentItem>,
  dependencies: ReadonlyArray<DependencyItem>,
  affectedIds: ReadonlySet<string>,
): Readonly<Record<string, LayoutPosition>> {
  const graph = new dagre.graphlib.Graph()
  graph.setDefaultEdgeLabel(() => ({}))
  graph.setGraph({
    rankdir: 'LR',
    nodesep: 44,
    ranksep: 210,
    marginx: 36,
    marginy: 36,
  })

  for (const comp of components) {
    const isAffected = affectedIds.has(comp.id)
    graph.setNode(comp.id, {
      width: isAffected ? AFFECTED_NODE_WIDTH : COMPACT_NODE_WIDTH,
      height: isAffected ? AFFECTED_NODE_HEIGHT : COMPACT_NODE_HEIGHT,
    })
  }

  const componentById = new Map(components.map((c) => [c.id, c]))
  const addedLayoutPairs = new Set<string>()
  for (const dep of dependencies) {
    const src = componentById.get(dep.sourceId)
    const tgt = componentById.get(dep.targetId)
    if (!src || !tgt) continue
    // Feed Dagre a single canonical forward edge (respecting tier order) so
    // bidirectional links keep Core on the left and Channels on the right.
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
    const isAffected = affectedIds.has(comp.id)
    const width = isAffected ? AFFECTED_NODE_WIDTH : COMPACT_NODE_WIDTH
    const height = isAffected ? AFFECTED_NODE_HEIGHT : COMPACT_NODE_HEIGHT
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
