import { describe, expect, it } from 'vitest'
import { evaluateComputedFields } from './computed-fields'
import { evaluateComputedTags } from './computed-tags'
import type {
  ComponentItem,
  CustomFieldDef,
  DependencyItem,
  TagItem,
  TagScheduleItem,
} from './schema'
import { evaluateTagSchedules, formatMinutesCompact } from './tag-schedules'

const NOW = Date.parse('2026-12-16T18:00:00.000Z')
const isoOffset = (minutes: number) =>
  new Date(NOW + minutes * 60_000).toISOString()

const baseTags: Array<TagItem> = [
  {
    id: 'tag-maint',
    scope: 'node',
    slug: 'maintenance',
    name: 'Maintenance',
    description: '',
    color: '#d97706',
    lineWidth: 2,
    lineStyle: 'dashed',
    animationType: null,
    alertLevel: null,
    computedRule: null,
    createdAt: isoOffset(-1000),
    updatedAt: isoOffset(-1000),
  },
  {
    id: 'tag-soon',
    scope: 'node',
    slug: 'maintenance-soon',
    name: 'Maintenance Soon',
    description: 'Reminder 60m before maintenance',
    color: '#f59e0b',
    lineWidth: 2,
    lineStyle: 'dotted',
    animationType: null,
    alertLevel: null,
    computedRule: {
      source: {
        kind: 'scheduled_tag',
        key: 'maintenance',
        equals: null,
        leadTimeMinutes: 60,
      },
      direction: 'downstream',
      allowedDepTagSlugs: [],
      depTagWeights: {},
      minDistance: 0,
      maxDistance: 2,
      flagAsAlert: true,
    },
    createdAt: isoOffset(-1000),
    updatedAt: isoOffset(-1000),
  },
  {
    id: 'tag-downstream-maint',
    scope: 'node',
    slug: 'upstream-maintenance',
    name: 'Upstream Maintenance',
    description: 'Propagated while maintenance tag is active',
    color: '#e11d48',
    lineWidth: 2,
    lineStyle: 'solid',
    animationType: null,
    alertLevel: null,
    computedRule: {
      source: {
        kind: 'node_tag',
        key: 'maintenance',
        equals: null,
      },
      direction: 'downstream',
      allowedDepTagSlugs: [],
      depTagWeights: {},
      minDistance: 1,
      maxDistance: 2,
      flagAsAlert: true,
    },
    createdAt: isoOffset(-1000),
    updatedAt: isoOffset(-1000),
  },
]

const components: Array<ComponentItem> = [
  {
    id: 'cmp-db',
    slug: 'db-primary',
    name: 'DB Primary',
    team: 'Data',
    ownerGroup: null,
    description: '',
    tier: 1,
    tagIds: [],
    customFields: {},
    createdAt: isoOffset(-1000),
    updatedAt: isoOffset(-1000),
  },
  {
    id: 'cmp-api',
    slug: 'payments-api',
    name: 'Payments API',
    team: 'Payments',
    ownerGroup: null,
    description: '',
    tier: 2,
    tagIds: [],
    customFields: {},
    createdAt: isoOffset(-1000),
    updatedAt: isoOffset(-1000),
  },
]

const dependencies: Array<DependencyItem> = [
  {
    id: 'dep-1',
    sourceId: 'cmp-db',
    targetId: 'cmp-api',
    impact: 'hard',
    impactDescription: 'API fails without primary DB',
    tagIds: [],
    customFields: {},
    createdAt: isoOffset(-1000),
  },
]

function makeSchedule(overrides: Partial<TagScheduleItem>): TagScheduleItem {
  return {
    id: 'sch-1',
    componentId: 'cmp-db',
    tagId: 'tag-maint',
    title: 'PG major upgrade',
    description: '',
    startsAt: isoOffset(45),
    endsAt: isoOffset(165),
    externalRef: 'CHG-101',
    cancelledAt: null,
    createdBy: 'admin',
    createdAt: isoOffset(-100),
    updatedAt: isoOffset(-100),
    ...overrides,
  }
}

describe('tag schedules & time-to-tag computed rules', () => {
  it('classifies upcoming, active, completed, and cancelled schedules', () => {
    const evalRes = evaluateTagSchedules(
      [
        makeSchedule({ id: 's-upcoming', startsAt: isoOffset(30), endsAt: isoOffset(90) }),
        makeSchedule({ id: 's-active', startsAt: isoOffset(-10), endsAt: isoOffset(50) }),
        makeSchedule({ id: 's-done', startsAt: isoOffset(-120), endsAt: isoOffset(-60) }),
        makeSchedule({
          id: 's-cancelled',
          startsAt: isoOffset(10),
          endsAt: isoOffset(40),
          cancelledAt: isoOffset(-5),
        }),
      ],
      NOW,
    )

    const byId = new Map(evalRes.items.map((i) => [i.schedule.id, i]))
    expect(byId.get('s-upcoming')?.phase).toBe('upcoming')
    expect(byId.get('s-upcoming')?.minutesUntilStart).toBe(30)
    expect(byId.get('s-active')?.phase).toBe('active')
    expect(byId.get('s-active')?.minutesUntilEnd).toBe(50)
    expect(byId.get('s-done')?.phase).toBe('completed')
    expect(byId.get('s-cancelled')?.phase).toBe('cancelled')
    expect(evalRes.activeTagIdsByComponent['cmp-db']).toEqual(['tag-maint'])
  })

  it('triggers time-to-tag reminder rule within leadTimeMinutes and propagates downstream', () => {
    const schedules = [makeSchedule({ startsAt: isoOffset(42), endsAt: isoOffset(120) })]
    const result = evaluateComputedTags({
      components,
      dependencies,
      events: [],
      tags: baseTags,
      tagSchedules: schedules,
      nowMs: NOW,
    })

    expect(result.nodeTagIdsByComponent['cmp-db']).toContain('tag-soon')
    expect(result.nodeTagIdsByComponent['cmp-api']).toContain('tag-soon')
    expect(result.nodeTagIdsByComponent['cmp-api']).not.toContain(
      'tag-downstream-maint',
    )

    const dbTrace = result.nodeTracesByComponent['cmp-db']?.find(
      (t) => t.tagId === 'tag-soon',
    )
    expect(dbTrace?.scheduleMinutesUntilStart).toBe(42)
    expect(dbTrace?.scheduleTitle).toBe('PG major upgrade')
  })

  it('does not trigger reminder before leadTimeMinutes window opens', () => {
    const schedules = [makeSchedule({ startsAt: isoOffset(90), endsAt: isoOffset(180) })]
    const result = evaluateComputedTags({
      components,
      dependencies,
      events: [],
      tags: baseTags,
      tagSchedules: schedules,
      nowMs: NOW,
    })

    expect(result.nodeTagIdsByComponent['cmp-db']).toEqual([])
    expect(result.nodeTagIdsByComponent['cmp-api']).toEqual([])
  })

  it('applies scheduled tag as active node_tag during [startsAt, endsAt] and feeds downstream rules', () => {
    const schedules = [makeSchedule({ startsAt: isoOffset(-15), endsAt: isoOffset(45) })]
    const result = evaluateComputedTags({
      components,
      dependencies,
      events: [],
      tags: baseTags,
      tagSchedules: schedules,
      nowMs: NOW,
    })

    // Reminder stops firing once active, and active maintenance propagates downstream
    expect(result.nodeTagIdsByComponent['cmp-db']).not.toContain('tag-soon')
    expect(result.nodeTagIdsByComponent['cmp-api']).toContain(
      'tag-downstream-maint',
    )
  })

  it('supports scheduled_tag source in computed custom fields too', () => {
    const fieldDefs: Array<CustomFieldDef> = [
      {
        id: 'cf-1',
        scope: 'node',
        key: 'upcoming_maint',
        label: 'Upcoming Maint',
        fieldType: 'text',
        options: [],
        showOnGraph: true,
        computedRule: {
          source: {
            kind: 'scheduled_tag',
            key: 'maintenance',
            equals: null,
            leadTimeMinutes: 60,
          },
          direction: 'downstream',
          allowedDepTagSlugs: [],
          depTagWeights: {},
          maxDistance: 2,
          outputMode: 'bands',
          bands: [
            { maxDistance: 0, value: 'Direct Window Soon' },
            { maxDistance: 2, value: 'Upstream Window Soon' },
          ],
          fallbackValue: null,
          flagAsAlert: true,
        },
        createdAt: isoOffset(-1000),
        updatedAt: isoOffset(-1000),
      },
    ]

    const computed = evaluateComputedFields({
      components,
      dependencies,
      events: [],
      tags: baseTags,
      customFields: fieldDefs,
      tagSchedules: [makeSchedule({ startsAt: isoOffset(20), endsAt: isoOffset(80) })],
      nowMs: NOW,
    })

    expect(computed['cmp-db']?.['upcoming_maint']?.value).toBe(
      'Direct Window Soon',
    )
    expect(computed['cmp-api']?.['upcoming_maint']?.value).toBe(
      'Upstream Window Soon',
    )
  })

  it('formats durations compactly', () => {
    expect(formatMinutesCompact(15)).toBe('15m')
    expect(formatMinutesCompact(60)).toBe('1h')
    expect(formatMinutesCompact(95)).toBe('1h 35m')
    expect(formatMinutesCompact(1440)).toBe('1d')
    expect(formatMinutesCompact(1500)).toBe('1d 1h')
  })
})
