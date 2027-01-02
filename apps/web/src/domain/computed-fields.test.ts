import { describe, expect, it } from 'vitest'
import { evaluateComputedFields } from './computed-fields'
import type {
  ComponentItem,
  CustomFieldDef,
  DependencyItem,
  DowntimeEventItem,
  TagItem,
} from './schema'

const now = '2026-12-16T12:00:00.000Z'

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
    id: 'tag-d-tech',
    scope: 'dependency',
    slug: 'technical',
    name: 'Technical',
    description: '',
    color: '#2563eb',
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
]

function comp(id: string, tagIds: ReadonlyArray<string> = []): ComponentItem {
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

function dep(
  id: string,
  sourceId: string,
  targetId: string,
  tagIds: ReadonlyArray<string>,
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

describe('graph-computed custom fields', () => {
  it('detects dependent outages using weighted distance bands across edge tags', () => {
    const components = [
      comp('cards', ['tag-n-pci']),
      comp('mobile'),
      comp('fraud'),
      comp('analytics'),
      comp('isolated'),
    ]
    const dependencies = [
      dep('d1', 'cards', 'mobile', ['tag-d-tech']), // weight 1
      dep('d2', 'cards', 'fraud', ['tag-d-queue']), // weight 2
      dep('d3', 'fraud', 'analytics', ['tag-d-tech']), // total weight 3
    ]
    const events: Array<DowntimeEventItem> = [
      {
        id: 'e1',
        componentId: 'cards',
        kind: 'outage',
        status: 'active',
        title: 'HSM down',
        description: '',
        startsAt: now,
        endsAt: null,
        externalSource: null,
        externalRef: null,
        createdBy: 'oncall',
        createdAt: now,
      },
    ]

    const customFields: Array<CustomFieldDef> = [
      {
        id: 'cf-1',
        scope: 'node',
        key: 'dependent_outage',
        label: 'Dependent Outage',
        fieldType: 'text',
        options: [],
        showOnGraph: true,
        computedRule: {
          source: { kind: 'active_outage', key: null, equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: { 'async-queue': 2 },
          maxDistance: 3,
          outputMode: 'bands',
          bands: [
            { maxDistance: 0, value: 'Source Outage' },
            { maxDistance: 1, value: 'Direct Impact' },
            { maxDistance: 2, value: 'Queued / Degraded' },
            { maxDistance: 3, value: 'Indirect Watch' },
          ],
          fallbackValue: null,
          flagAsAlert: true,
        },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'cf-2',
        scope: 'node',
        key: 'pci_hops',
        label: 'PCI Distance',
        fieldType: 'number',
        options: [],
        showOnGraph: false,
        computedRule: {
          source: { kind: 'node_tag', key: 'pci-dss', equals: null },
          direction: 'downstream',
          allowedDepTagSlugs: ['technical'],
          depTagWeights: {},
          maxDistance: 2,
          outputMode: 'distance',
          bands: [],
          fallbackValue: null,
          flagAsAlert: false,
        },
        createdAt: now,
        updatedAt: now,
      },
    ]

    const result = evaluateComputedFields({
      components,
      dependencies,
      events,
      tags,
      customFields,
    })

    expect(result['cards']?.['dependent_outage']?.value).toBe('Source Outage')
    expect(result['cards']?.['dependent_outage']?.distance).toBe(0)
    expect(result['mobile']?.['dependent_outage']?.value).toBe('Direct Impact')
    expect(result['mobile']?.['dependent_outage']?.distance).toBe(1)
    expect(result['fraud']?.['dependent_outage']?.value).toBe('Queued / Degraded')
    expect(result['fraud']?.['dependent_outage']?.distance).toBe(2)
    expect(result['analytics']?.['dependent_outage']?.value).toBe('Indirect Watch')
    expect(result['analytics']?.['dependent_outage']?.distance).toBe(3)
    expect(result['isolated']?.['dependent_outage']).toBeUndefined()

    // PCI distance only follows 'technical' edges, so fraud (via async-queue) is excluded
    expect(result['cards']?.['pci_hops']?.value).toBe(0)
    expect(result['mobile']?.['pci_hops']?.value).toBe(1)
    expect(result['fraud']?.['pci_hops']).toBeUndefined()
  })

  it('respects allowedImpacts on computed field rules and defaults to all when omitted or empty', () => {
    const components = [comp('a'), comp('b'), comp('c'), comp('d')]
    const dependencies = [
      dep('d1', 'a', 'b', [], 'hard'),
      dep('d2', 'a', 'c', [], 'partial'),
      dep('d3', 'a', 'd', [], 'soft'),
    ]
    const events: Array<DowntimeEventItem> = [
      {
        id: 'e1',
        componentId: 'a',
        kind: 'outage',
        status: 'active',
        title: 'Down',
        description: '',
        startsAt: now,
        endsAt: null,
        externalSource: null,
        externalRef: null,
        createdBy: 'oncall',
        createdAt: now,
      },
    ]
    const baseRule = {
      source: { kind: 'active_outage' as const, key: null, equals: null },
      direction: 'downstream' as const,
      allowedDepTagSlugs: [],
      depTagWeights: {},
      maxDistance: 2,
      outputMode: 'distance' as const,
      bands: [],
      fallbackValue: null,
      flagAsAlert: false,
    }
    const customFields: Array<CustomFieldDef> = [
      {
        id: 'cf-filtered',
        scope: 'node',
        key: 'filtered_dist',
        label: 'Filtered',
        fieldType: 'number',
        options: [],
        showOnGraph: false,
        computedRule: { ...baseRule, allowedImpacts: ['hard', 'partial'] },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'cf-empty',
        scope: 'node',
        key: 'empty_dist',
        label: 'Empty filter',
        fieldType: 'number',
        options: [],
        showOnGraph: false,
        computedRule: { ...baseRule, allowedImpacts: [] },
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'cf-omitted',
        scope: 'node',
        key: 'omitted_dist',
        label: 'Omitted filter',
        fieldType: 'number',
        options: [],
        showOnGraph: false,
        computedRule: baseRule,
        createdAt: now,
        updatedAt: now,
      },
    ]

    const result = evaluateComputedFields({
      components,
      dependencies,
      events,
      tags,
      customFields,
    })

    expect(result['b']?.['filtered_dist']?.value).toBe(1)
    expect(result['c']?.['filtered_dist']?.value).toBe(1)
    expect(result['d']?.['filtered_dist']).toBeUndefined()

    expect(result['d']?.['empty_dist']?.value).toBe(1)
    expect(result['d']?.['omitted_dist']?.value).toBe(1)
  })
})
