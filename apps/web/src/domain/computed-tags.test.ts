import { describe, expect, it } from 'vitest'
import { evaluateComputedTags } from './computed-tags'
import type {
  ComponentItem,
  DependencyItem,
  DowntimeEventItem,
  TagItem,
} from './schema'

const now = '2026-12-16T12:00:00.000Z'

function makeComp(id: string, tagIds: ReadonlyArray<string> = []): ComponentItem {
  return {
    id,
    slug: id,
    name: id.toUpperCase(),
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
  tagIds: ReadonlyArray<string> = [],
  impact: DependencyItem['impact'] = 'hard',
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

describe('computed node and dependency tags', () => {
  it('applies computed node tags and dependency tags within min..max weighted distance', () => {
    const tags: Array<TagItem> = [
      {
        id: 'tag-n-pci',
        scope: 'node',
        slug: 'pci-dss',
        name: 'PCI-DSS',
        description: '',
        color: '#e11d48',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        alertLevel: null,
        computedRule: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tag-d-queue',
        scope: 'dependency',
        slug: 'async-queue',
        name: 'Async Queue',
        description: '',
        color: null,
        lineWidth: null,
        lineStyle: 'dotted',
        animationType: 'flow',
        alertLevel: null,
        computedRule: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tag-n-blast',
        scope: 'node',
        slug: 'outage-blast',
        name: 'Outage Blast',
        description: '',
        color: '#ef4444',
        lineWidth: 4,
        lineStyle: 'solid',
        animationType: null,
        alertLevel: null,
        computedRule: {
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          minDistance: 1,
          maxDistance: 1,
          flagAsAlert: true,
        },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tag-d-impact-flow',
        scope: 'dependency',
        slug: 'active-impact-flow',
        name: 'Active Impact Flow',
        description: '',
        color: '#ef4444',
        lineWidth: 3,
        lineStyle: null,
        animationType: 'marching',
        alertLevel: null,
        computedRule: {
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          minDistance: 1,
          maxDistance: 2,
          flagAsAlert: false,
        },
        createdAt: now,
        updatedAt: now,
      },
    ]

    const components = [
      makeComp('cards', ['tag-n-pci']),
      makeComp('mobile'),
      makeComp('fraud'),
      makeComp('far'),
    ]
    const dependencies = [
      makeDep('d1', 'cards', 'mobile'),
      makeDep('d2', 'cards', 'fraud', ['tag-d-queue']),
      makeDep('d3', 'fraud', 'far'),
    ]
    const events: Array<DowntimeEventItem> = [
      {
        id: 'e1',
        componentId: 'cards',
        kind: 'outage',
        status: 'active',
        title: 'HSM timeout',
        description: '',
        startsAt: now,
        endsAt: null,
        externalSource: null,
        externalRef: null,
        createdBy: 'oncall',
        createdAt: now,
      },
    ]

    const res = evaluateComputedTags({ components, dependencies, events, tags })

    // minDistance=1 excludes cards (dist 0); mobile (dist 1) matches; fraud (dist 2 via queue) excluded
    expect(res.nodeTagIdsByComponent['cards']).toEqual([])
    expect(res.nodeTagIdsByComponent['mobile']).toEqual(['tag-n-blast'])
    expect(res.nodeTracesByComponent['mobile']?.[0]?.sourceComponentName).toBe('CARDS')
    expect(res.nodeTagIdsByComponent['fraud']).toEqual([])

    // Dependency tag covers d1 (dist 1) and d2 (dist 2), but not d3 (dist 3)
    expect(res.depTagIdsByDependency['d1']).toEqual(['tag-d-impact-flow'])
    expect(res.depTagIdsByDependency['d2']).toEqual(['tag-d-impact-flow'])
    expect(res.depTagIdsByDependency['d3']).toEqual([])
  })

  it('filters traversal by allowedImpacts when configured, and follows all impacts when omitted or empty', () => {
    const baseRule = {
      source: { kind: 'active_outage' as const, key: null, equals: null },
      direction: 'downstream' as const,
      allowedDepTagSlugs: [],
      depTagWeights: {},
      minDistance: 1,
      maxDistance: 2,
      flagAsAlert: true,
    }
    const tags: Array<TagItem> = [
      {
        id: 'tag-hard-only',
        scope: 'node',
        slug: 'hard-only',
        name: 'Hard only',
        description: '',
        color: '#ef4444',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        alertLevel: null,
        computedRule: { ...baseRule, allowedImpacts: ['hard'] },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'tag-all-impacts',
        scope: 'node',
        slug: 'all-impacts',
        name: 'All impacts',
        description: '',
        color: '#f59e0b',
        lineWidth: null,
        lineStyle: null,
        animationType: null,
        alertLevel: null,
        computedRule: baseRule,
        createdAt: now,
        updatedAt: now,
      },
    ]
    const components = [
      makeComp('src'),
      makeComp('hard-tgt'),
      makeComp('partial-tgt'),
      makeComp('soft-tgt'),
    ]
    const dependencies = [
      makeDep('d-hard', 'src', 'hard-tgt', [], 'hard'),
      makeDep('d-partial', 'src', 'partial-tgt', [], 'partial'),
      makeDep('d-soft', 'src', 'soft-tgt', [], 'soft'),
    ]
    const events: Array<DowntimeEventItem> = [
      {
        id: 'e1',
        componentId: 'src',
        kind: 'outage',
        status: 'active',
        title: 'Outage',
        description: '',
        startsAt: now,
        endsAt: null,
        externalSource: null,
        externalRef: null,
        createdBy: 'oncall',
        createdAt: now,
      },
    ]

    const res = evaluateComputedTags({ components, dependencies, events, tags })
    expect(res.nodeTagIdsByComponent['hard-tgt']).toEqual(['tag-hard-only', 'tag-all-impacts'])
    expect(res.nodeTagIdsByComponent['partial-tgt']).toEqual(['tag-all-impacts'])
    expect(res.nodeTagIdsByComponent['soft-tgt']).toEqual(['tag-all-impacts'])
  })
})
