import { describe, expect, it } from 'vitest'
import {
  computeHoverPathHighlight,
  type DirectedEdgePair,
} from './path-highlight'

function edge(sourceId: string, targetId: string): DirectedEdgePair {
  return { key: `${sourceId}::${targetId}`, sourceId, targetId }
}

describe('computeHoverPathHighlight', () => {
  const edges: Array<DirectedEdgePair> = [
    edge('a', 'b'),
    edge('b', 'n'),
    edge('n', 'c'),
    edge('c', 'd'),
    // Side branches & bypass that do not pass through `n`
    edge('a', 'x'),
    edge('y', 'd'),
    edge('a', 'd'),
    // Disconnected component
    edge('p', 'q'),
  ]

  it('returns null when nothing is hovered', () => {
    expect(
      computeHoverPathHighlight({
        edges,
        hoveredNodeId: null,
        hoveredEdgeKey: null,
      }),
    ).toBeNull()
  })

  it('highlights full upstream and downstream paths through a hovered node without side branches or bypasses', () => {
    const res = computeHoverPathHighlight({
      edges,
      hoveredNodeId: 'n',
      hoveredEdgeKey: null,
    })
    expect(res).not.toBeNull()
    expect(Array.from(res!.nodeIds).sort()).toEqual(['a', 'b', 'c', 'd', 'n'])
    expect(Array.from(res!.edgeKeys).sort()).toEqual([
      'a::b',
      'b::n',
      'c::d',
      'n::c',
    ])
  })

  it('highlights full start-to-end path through a hovered edge excluding side branches off its endpoints', () => {
    const edgeGraph: Array<DirectedEdgePair> = [
      edge('root', 's'),
      edge('s', 't'),
      edge('t', 'leaf'),
      // Side branches off `s` and into `t` that don't traverse `s -> t`
      edge('s', 'side-out'),
      edge('side-in', 't'),
    ]

    const res = computeHoverPathHighlight({
      edges: edgeGraph,
      hoveredNodeId: null,
      hoveredEdgeKey: 's::t',
    })
    expect(res).not.toBeNull()
    expect(Array.from(res!.nodeIds).sort()).toEqual(['leaf', 'root', 's', 't'])
    expect(Array.from(res!.edgeKeys).sort()).toEqual([
      'root::s',
      's::t',
      't::leaf',
    ])
  })

  it('handles cycles safely without infinite loops', () => {
    const cyclic: Array<DirectedEdgePair> = [
      edge('a', 'b'),
      edge('b', 'c'),
      edge('c', 'a'),
      edge('other1', 'other2'),
    ]
    const res = computeHoverPathHighlight({
      edges: cyclic,
      hoveredNodeId: 'b',
      hoveredEdgeKey: null,
    })
    expect(res).not.toBeNull()
    expect(Array.from(res!.nodeIds).sort()).toEqual(['a', 'b', 'c'])
    expect(Array.from(res!.edgeKeys).sort()).toEqual(['a::b', 'b::c', 'c::a'])
  })
})
