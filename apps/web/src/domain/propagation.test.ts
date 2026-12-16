import { describe, expect, it } from 'vitest'
import {
  computeImpactPropagation,
  propagateAcrossEdge,
} from './propagation'
import type {
  ComponentItem,
  DependencyItem,
  DowntimeEventItem,
} from './schema'

const now = '2026-12-16T12:00:00.000Z'

function makeComponent(id: string, name: string): ComponentItem {
  return {
    id,
    slug: id,
    name,
    team: 'Team',
    ownerGroup: null,
    description: '',
    tier: 0,
    tagIds: [],
    customFields: {},
    createdAt: now,
    updatedAt: now,
  }
}

function makeDep(
  id: string,
  sourceId: string,
  targetId: string,
  type: DependencyItem['type'],
  tagIds: ReadonlyArray<string> = [],
): DependencyItem {
  return {
    id,
    sourceId,
    targetId,
    type,
    impactDescription: '',
    tagIds,
    customFields: {},
    createdAt: now,
  }
}

function makeEvent(
  overrides: Partial<DowntimeEventItem> &
    Pick<DowntimeEventItem, 'id' | 'componentId' | 'kind' | 'status'>,
): DowntimeEventItem {
  return {
    title: 'Test event',
    description: '',
    startsAt: now,
    endsAt: null,
    externalSource: null,
    externalRef: null,
    createdBy: 'tester',
    createdAt: now,
    ...overrides,
  }
}

describe('impact propagation', () => {
  it('weakens severity according to dependency type', () => {
    expect(propagateAcrossEdge('outage', 'hard')).toBe('outage')
    expect(propagateAcrossEdge('outage', 'degraded')).toBe('degraded')
    expect(propagateAcrossEdge('outage', 'async')).toBe('delayed')
    expect(propagateAcrossEdge('outage', 'deployment')).toBeNull()
    expect(propagateAcrossEdge('release', 'deployment')).toBe('release')
  })

  it('propagates outages and planned downtimes transitively and marks edges reaching monitored nodes', () => {
    const components = [
      makeComponent('a', 'Core Ledger'),
      makeComponent('b', 'Payments'),
      makeComponent('c', 'Mobile App'),
      makeComponent('d', 'Analytics'),
    ]
    const dependencies = [
      makeDep('e1', 'a', 'b', 'hard'),
      makeDep('e2', 'b', 'c', 'degraded'),
      makeDep('e3', 'b', 'd', 'async'),
    ]
    const events = [
      makeEvent({
        id: 'ev1',
        componentId: 'a',
        kind: 'outage',
        status: 'active',
      }),
      makeEvent({
        id: 'ev2',
        componentId: 'a',
        kind: 'planned_downtime',
        status: 'scheduled',
      }),
    ]

    const result = computeImpactPropagation({
      components,
      dependencies,
      events,
      monitoredComponentIds: ['c'],
    })

    expect(result.components['a']?.effectiveSeverity).toBe('outage')
    expect(result.components['b']?.effectiveSeverity).toBe('outage')
    expect(result.components['c']?.effectiveSeverity).toBe('degraded')
    expect(result.components['d']?.effectiveSeverity).toBe('delayed')

    expect(result.impactedMonitoredIds).toEqual(['c'])
    expect(result.edges['e1']?.reachesMonitored).toBe(true)
    expect(result.edges['e2']?.reachesMonitored).toBe(true)
    expect(result.edges['e3']?.reachesMonitored).toBe(false)
    expect(result.edges['e2']?.activeSeverity).toBe('degraded')
    expect(result.edges['e2']?.plannedSeverity).toBe('planned')
  })

  it('handles cyclic graphs without infinite loops and ignores resolved events', () => {
    const components = [makeComponent('a', 'A'), makeComponent('b', 'B')]
    const dependencies = [
      makeDep('e1', 'a', 'b', 'hard'),
      makeDep('e2', 'b', 'a', 'hard'),
    ]
    const events = [
      makeEvent({
        id: 'ev-active',
        componentId: 'a',
        kind: 'outage',
        status: 'active',
      }),
      makeEvent({
        id: 'ev-resolved',
        componentId: 'b',
        kind: 'outage',
        status: 'resolved',
      }),
    ]

    const result = computeImpactPropagation({
      components,
      dependencies,
      events,
      monitoredComponentIds: [],
    })

    expect(result.components['a']?.effectiveSeverity).toBe('outage')
    expect(result.components['b']?.effectiveSeverity).toBe('outage')
  })

  it('supports multiple tagged edges on the same pair and asymmetric bidirectional edges', () => {
    const components = [makeComponent('a', 'Core'), makeComponent('b', 'Payments')]
    const dependencies = [
      // Two dependencies A -> B: async AND hard (hard should win)
      makeDep('ab-tech', 'a', 'b', 'async', ['tag-tech']),
      makeDep('ab-biz', 'a', 'b', 'hard', ['tag-biz']),
      // Opposite direction B -> A: degraded only
      makeDep('ba-logic', 'b', 'a', 'degraded', ['tag-logic']),
    ]

    const fromA = computeImpactPropagation({
      components,
      dependencies,
      events: [
        makeEvent({ id: 'ev-a', componentId: 'a', kind: 'outage', status: 'active' }),
      ],
      monitoredComponentIds: ['b'],
    })
    expect(fromA.components['b']?.effectiveSeverity).toBe('outage')
    expect(fromA.edges['ab-tech']?.activeSeverity).toBe('delayed')
    expect(fromA.edges['ab-biz']?.activeSeverity).toBe('outage')
    expect(fromA.edges['ba-logic']?.activeSeverity).toBeNull()

    const fromB = computeImpactPropagation({
      components,
      dependencies,
      events: [
        makeEvent({ id: 'ev-b', componentId: 'b', kind: 'outage', status: 'active' }),
      ],
      monitoredComponentIds: ['a'],
    })
    expect(fromB.components['a']?.effectiveSeverity).toBe('degraded')
    expect(fromB.edges['ba-logic']?.activeSeverity).toBe('degraded')
    expect(fromB.edges['ab-biz']?.activeSeverity).toBeNull()
  })
})
