import { describe, expect, it } from 'vitest'
import { ALERTS_MUTED_TAG, STATUS_TAG_DOWN } from './alert-tags'
import { evaluateAlerts } from './alerts'
import {
  DEPENDENCY_IMPACTS,
  propagateImpact,
  type DependencyImpact,
} from './impact'
import {
  computeImpactPropagation,
  propagateAcrossEdge,
} from './propagation'
import type {
  ComponentItem,
  DependencyItem,
  DowntimeEventItem,
  ImpactSeverity,
  TagItem,
} from './schema'

const now = '2026-12-16T12:00:00.000Z'

function makeComponent(
  id: string,
  name: string,
  tagIds: ReadonlyArray<string> = [],
): ComponentItem {
  return {
    id,
    slug: id,
    name,
    team: 'Team',
    ownerGroup: null,
    description: '',
    tier: 0,
    tagIds,
    customFields: {},
    createdAt: now,
    updatedAt: now,
  }
}

function makeDep(
  id: string,
  sourceId: string,
  targetId: string,
  impact: DependencyImpact,
  tagIds: ReadonlyArray<string> = [],
): DependencyItem {
  return {
    id,
    sourceId,
    targetId,
    impact,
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

function makeNodeTag(
  id: string,
  slug: string,
  alertLevel: TagItem['alertLevel'] = null,
): TagItem {
  return {
    id,
    scope: 'node',
    slug,
    name: slug,
    description: '',
    color: null,
    lineWidth: null,
    lineStyle: null,
    animationType: null,
    computedRule: null,
    alertLevel,
    createdAt: now,
    updatedAt: now,
  }
}

describe('impact propagation rule table', () => {
  const expected: Record<
    DependencyImpact,
    Record<ImpactSeverity, ImpactSeverity | null>
  > = {
    hard: {
      operational: null,
      release: 'release',
      planned: 'planned',
      delayed: 'delayed',
      degraded: 'degraded',
      outage: 'outage',
    },
    partial: {
      operational: null,
      release: 'release',
      planned: 'planned',
      delayed: 'delayed',
      degraded: 'degraded',
      outage: 'degraded',
    },
    performance: {
      operational: null,
      release: 'release',
      planned: 'planned',
      delayed: 'delayed',
      degraded: 'delayed',
      outage: 'delayed',
    },
    soft: {
      operational: null,
      release: null,
      planned: null,
      delayed: null,
      degraded: null,
      outage: null,
    },
  }

  const severities: ReadonlyArray<ImpactSeverity> = [
    'operational',
    'release',
    'planned',
    'delayed',
    'degraded',
    'outage',
  ]

  it.each(
    DEPENDENCY_IMPACTS.flatMap((impact) =>
      severities.map(
        (incoming) =>
          [impact, incoming, expected[impact][incoming]] as const,
      ),
    ),
  )('impact=%s with incoming=%s -> %s', (impact, incoming, result) => {
    expect(propagateImpact(incoming, impact)).toBe(result)
    expect(propagateAcrossEdge(incoming, impact)).toBe(result)
  })
})

describe('impact propagation graph', () => {
  it('propagates outages and planned downtimes transitively and marks edges reaching monitored nodes', () => {
    const components = [
      makeComponent('a', 'Core Ledger'),
      makeComponent('b', 'Payments'),
      makeComponent('c', 'Mobile App'),
      makeComponent('d', 'Analytics'),
      makeComponent('e', 'Directory'),
    ]
    const dependencies = [
      makeDep('e1', 'a', 'b', 'hard'),
      makeDep('e2', 'b', 'c', 'partial'),
      makeDep('e3', 'b', 'd', 'performance'),
      makeDep('e4', 'b', 'e', 'soft'),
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
    expect(result.components['e']?.effectiveSeverity).toBe('operational')

    expect(result.impactedMonitoredIds).toEqual(['c'])
    expect(result.edges['e1']?.reachesMonitored).toBe(true)
    expect(result.edges['e2']?.reachesMonitored).toBe(true)
    expect(result.edges['e3']?.reachesMonitored).toBe(false)
    expect(result.edges['e2']?.activeSeverity).toBe('degraded')
    expect(result.edges['e2']?.plannedSeverity).toBe('planned')
    expect(result.edges['e3']?.plannedSeverity).toBe('planned')
    expect(result.edges['e4']?.activeSeverity).toBeNull()
    expect(result.edges['e4']?.plannedSeverity).toBeNull()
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
      // Two dependencies A -> B: performance AND hard (hard should win)
      makeDep('ab-tech', 'a', 'b', 'performance', ['tag-tech']),
      makeDep('ab-biz', 'a', 'b', 'hard', ['tag-biz']),
      // Opposite direction B -> A: partial only
      makeDep('ba-logic', 'b', 'a', 'partial', ['tag-logic']),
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

  it('spreads probe-down outages over hard and partial, not over soft, and not when muted', () => {
    const downTag = makeNodeTag('t-down', STATUS_TAG_DOWN, 'warning')
    const mutedTag = makeNodeTag('t-muted', ALERTS_MUTED_TAG, null)
    const components = [
      makeComponent('cf', 'Cloudflare', ['t-down']),
      makeComponent('hard-dst', 'Hard Consumer'),
      makeComponent('partial-dst', 'Partial Consumer'),
      makeComponent('soft-dst', 'Soft Consumer'),
    ]
    const dependencies = [
      makeDep('d-hard', 'cf', 'hard-dst', 'hard'),
      makeDep('d-partial', 'cf', 'partial-dst', 'partial'),
      makeDep('d-soft', 'cf', 'soft-dst', 'soft'),
    ]

    const active = computeImpactPropagation({
      components,
      dependencies,
      events: [],
      tags: [downTag, mutedTag],
      monitoredComponentIds: ['hard-dst', 'soft-dst'],
    })

    expect(active.components['cf']?.effectiveSeverity).toBe('outage')
    expect(active.components['cf']?.isProbeDown).toBe(true)
    expect(active.components['cf']?.directEvents).toEqual([])
    expect(active.components['hard-dst']?.effectiveSeverity).toBe('outage')
    expect(active.components['hard-dst']?.hasActiveOutageImpact).toBe(true)
    expect(active.components['hard-dst']?.propagatedImpacts).toEqual([
      {
        source: { kind: 'component', componentId: 'cf', componentName: 'Cloudflare' },
        sourceComponentId: 'cf',
        sourceComponentName: 'Cloudflare',
        severity: 'outage',
        isPlanned: false,
        pathIds: ['cf', 'hard-dst'],
        viaImpacts: ['hard'],
      },
    ])
    expect(active.components['partial-dst']?.effectiveSeverity).toBe('degraded')
    expect(active.components['soft-dst']?.effectiveSeverity).toBe('operational')
    expect(active.edges['d-soft']?.activeSeverity).toBeNull()
    expect(active.impactedMonitoredIds).toEqual(['hard-dst'])

    // Muted with alerts-muted: does not spread
    const mutedByTag = computeImpactPropagation({
      components: [
        makeComponent('cf', 'Cloudflare', ['t-down', 't-muted']),
        ...components.slice(1),
      ],
      dependencies,
      events: [],
      tags: [downTag, mutedTag],
      monitoredComponentIds: ['hard-dst'],
    })
    expect(mutedByTag.components['cf']?.effectiveSeverity).toBe('operational')
    expect(mutedByTag.components['hard-dst']?.effectiveSeverity).toBe('operational')
    expect(mutedByTag.impactedMonitoredIds).toEqual([])

    // Muted because the down tag's alertLevel is off (null): does not spread
    const mutedByLevel = computeImpactPropagation({
      components,
      dependencies,
      events: [],
      tags: [makeNodeTag('t-down', STATUS_TAG_DOWN, null)],
      monitoredComponentIds: ['hard-dst'],
    })
    expect(mutedByLevel.components['cf']?.effectiveSeverity).toBe('operational')
    expect(mutedByLevel.components['hard-dst']?.effectiveSeverity).toBe('operational')
  })

  it('does not count or propagate a component twice when it is both probe-down and has a recorded outage', () => {
    const downTag = makeNodeTag('t-down', STATUS_TAG_DOWN, 'warning')
    const components = [
      makeComponent('cf', 'Cloudflare', ['t-down']),
      makeComponent('app', 'App'),
    ]
    const dependencies = [makeDep('d1', 'cf', 'app', 'hard')]
    const evt = makeEvent({
      id: 'ev-cf',
      componentId: 'cf',
      kind: 'outage',
      status: 'active',
      title: 'DNS outage',
    })

    const res = computeImpactPropagation({
      components,
      dependencies,
      events: [evt],
      tags: [downTag],
      monitoredComponentIds: ['cf', 'app'],
    })

    expect(res.impactedMonitoredIds).toEqual(['cf', 'app'])
    expect(res.components['cf']?.directEvents).toEqual([evt])
    expect(res.components['app']?.propagatedImpacts).toHaveLength(1)
    expect(res.components['app']?.propagatedImpacts[0]?.source).toEqual({
      kind: 'event',
      event: evt,
    })
  })

  it('agrees with alerts on which components are down across custom downTags, alerts-muted, and alertLevel off', () => {
    const tags = [
      makeNodeTag('t-custom-down', 'custom.down', 'critical'),
      makeNodeTag('t-off-down', 'off.down', null),
      makeNodeTag('t-muted', ALERTS_MUTED_TAG, null),
    ]
    const components = [
      makeComponent('down-active', 'Active Down', ['t-custom-down']),
      makeComponent('down-muted-tag', 'Muted By Tag', ['t-custom-down', 't-muted']),
      makeComponent('down-muted-level', 'Muted By Level', ['t-off-down']),
      makeComponent('healthy', 'Healthy', []),
    ]
    const downTags = ['custom.down', 'off.down']

    const prop = computeImpactPropagation({
      components,
      dependencies: [],
      events: [],
      tags,
      downTags,
      monitoredComponentIds: [],
    })
    const alertEval = evaluateAlerts({
      mesh: {
        components,
        dependencies: [],
        tags,
        events: [],
        tagSchedules: [],
        computedTags: { nodeTagIdsByComponent: {} },
        tagScheduleEval: { activeTagIdsByComponent: {} },
      },
      previous: [],
      incidents: [],
      nowMs: Date.parse(now),
      downTags,
    })

    const mapDownIds = components
      .filter((c) => prop.components[c.id]?.isProbeDown)
      .map((c) => c.id)
    const alertDownIds = alertEval.states.map((s) => s.key)

    expect(mapDownIds).toEqual(['down-active'])
    expect(alertDownIds).toEqual(mapDownIds)
  })
})
