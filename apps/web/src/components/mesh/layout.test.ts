import { describe, expect, it } from 'vitest'
import type { ComponentItem, DependencyItem } from '@/domain/schema'
import {
  computeNeighborNodePosition,
  layoutFilteredMeshGraph,
  layoutMeshGraph,
  resolveConnectionDirection,
} from './layout'

function makeComp(id: string, team = 'Core', tier = 1): ComponentItem {
  return {
    id,
    slug: id,
    name: id,
    team,
    ownerGroup: null,
    description: '',
    tier,
    tagIds: [],
    customFields: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function makeDep(sourceId: string, targetId: string): DependencyItem {
  return {
    id: `${sourceId}-${targetId}`,
    sourceId,
    targetId,
    impact: 'hard',
    impactDescription: '',
    tagIds: [],
    customFields: {},
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('layoutMeshGraph', () => {
  const components = [
    makeComp('root', 'Infra', 1),
    makeComp('mid', 'Platform', 2),
    makeComp('focus', 'Payments', 2),
    makeComp('child', 'Channels', 3),
    makeComp('leaf', 'Channels', 3),
    makeComp('other', 'Other', 2),
  ]
  const deps = [
    makeDep('root', 'mid'),
    makeDep('mid', 'focus'),
    makeDep('focus', 'child'),
    makeDep('child', 'leaf'),
  ]
  const emptyAffected = new Set<string>()

  it('places upstream on the left, focus in center, downstream on the right, and unrelated below in focus mode', () => {
    const pos = layoutMeshGraph(components, deps, emptyAffected, {
      mode: 'focus',
      focusNodeId: 'focus',
    })

    // Strictly ordered left-to-right: root < mid < focus < child < leaf
    expect(pos['root']!.x).toBeLessThan(pos['mid']!.x)
    expect(pos['mid']!.x).toBeLessThan(pos['focus']!.x)
    expect(pos['focus']!.x).toBeLessThan(pos['child']!.x)
    expect(pos['child']!.x).toBeLessThan(pos['leaf']!.x)

    // Unrelated node sits neatly below the focal row
    expect(pos['other']!.y).toBeGreaterThan(pos['focus']!.y + 100)
  })

  it('centers upstream on the left and downstream on the right around a focused edge', () => {
    const pos = layoutMeshGraph(components, deps, emptyAffected, {
      mode: 'focus',
      focusEdge: { sourceId: 'mid', targetId: 'focus' },
    })

    expect(pos['root']!.x).toBeLessThan(pos['mid']!.x)
    expect(pos['mid']!.x).toBeLessThan(pos['focus']!.x)
    expect(pos['focus']!.x).toBeLessThan(pos['child']!.x)
    expect(pos['child']!.x).toBeLessThan(pos['leaf']!.x)
    expect(pos['other']!.y).toBeGreaterThan(pos['focus']!.y + 100)
  })

  it('produces finite coordinates for dagre-lr, radial, and grid modes', () => {
    for (const mode of ['dagre-lr', 'radial', 'grid'] as const) {
      const pos = layoutMeshGraph(components, deps, emptyAffected, { mode })
      for (const comp of components) {
        expect(Number.isFinite(pos[comp.id]?.x)).toBe(true)
        expect(Number.isFinite(pos[comp.id]?.y)).toBe(true)
      }
    }
  })

  it('resolves connection direction from left (upstream) and right (downstream) handles', () => {
    expect(resolveConnectionDirection('node-a', 'add-right', 'node-b')).toEqual(
      { sourceId: 'node-a', targetId: 'node-b' },
    )
    expect(resolveConnectionDirection('node-a', 'add-left', 'node-b')).toEqual({
      sourceId: 'node-b',
      targetId: 'node-a',
    })
  })

  it('places neighbor nodes to the left/right without overlapping existing nodes', () => {
    const anchor = { x: 400, y: 200 }
    const firstRight = computeNeighborNodePosition(anchor, 'downstream', [
      anchor,
    ])
    expect(firstRight).toEqual({ x: 700, y: 200 })

    const secondRight = computeNeighborNodePosition(anchor, 'downstream', [
      anchor,
      firstRight,
    ])
    expect(secondRight.x).toBe(700)
    expect(Math.abs(secondRight.y - firstRight.y)).toBeGreaterThanOrEqual(76)

    const firstLeft = computeNeighborNodePosition(anchor, 'upstream', [anchor])
    expect(firstLeft).toEqual({ x: 100, y: 200 })
  })

  it('lays out only active nodes and edges while placing dimmed nodes cleanly below', () => {
    const active = [makeComp('a', 'Core'), makeComp('b', 'Core')]
    const dimmed = [makeComp('x', 'Other'), makeComp('y', 'Other')]
    const activeDeps = [makeDep('a', 'b')]

    const withoutDimmed = layoutMeshGraph(active, activeDeps, emptyAffected, {
      mode: 'dagre-lr',
    })
    const withDimmed = layoutFilteredMeshGraph({
      activeComponents: active,
      activeDependencies: activeDeps,
      dimmedComponents: dimmed,
      affectedIds: emptyAffected,
      options: { mode: 'dagre-lr' },
    })

    // Active node positions are completely unaffected by filtered-out nodes/edges
    expect(withDimmed['a']).toEqual(withoutDimmed['a'])
    expect(withDimmed['b']).toEqual(withoutDimmed['b'])

    // Dimmed nodes sit cleanly below the active subgraph
    const maxActiveY = Math.max(withDimmed['a']!.y, withDimmed['b']!.y)
    expect(withDimmed['x']!.y).toBeGreaterThan(maxActiveY + 100)
    expect(withDimmed['y']!.y).toBeGreaterThan(maxActiveY + 100)
  })
})
