import { describe, expect, it } from 'vitest'
import type { ComponentHistoryEntry, TagItem } from './schema'
import {
  buildNodeHistoryVisuals,
  resolveHistoryRange,
} from './history-timeline'

function makeTag(slug: string, name: string, color: string): TagItem {
  return {
    id: `tag-${slug}`,
    scope: 'node',
    slug,
    name,
    description: '',
    color,
    lineWidth: null,
    lineStyle: null,
    animationType: null,
    alertLevel: null,
    computedRule: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('buildNodeHistoryVisuals', () => {
  const sampleTags = [
    makeTag('probe.status.up', 'Probe Up', '#16a34a'),
    makeTag('probe.status.down', 'Probe Down', '#ef4444'),
    makeTag('probe.http.up', 'HTTP Up', '#22c55e'),
    makeTag('probe.http.down', 'HTTP Down', '#dc2626'),
    makeTag('critical', 'Critical', '#e11d48'),
  ]

  it('groups dot-prefixed tags into combined tracks, plots numeric charts, and builds HA state bars', () => {
    const t0 = Date.parse('2026-12-16T16:00:00.000Z')
    const t1 = Date.parse('2026-12-16T16:10:00.000Z')
    const t2 = Date.parse('2026-12-16T16:20:00.000Z')
    const now = Date.parse('2026-12-16T16:30:00.000Z')

    const entries: ReadonlyArray<ComponentHistoryEntry> = [
      {
        id: 'h3',
        componentId: 'c1',
        kind: 'probe',
        actor: 'API Service',
        tagsAdded: ['probe.status.up'],
        tagsRemoved: ['probe.status.down'],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: 3000, after: 28 },
          { key: 'probe.result.error', before: 'Timeout', after: null },
        ],
        createdAt: new Date(t2).toISOString(),
      },
      {
        id: 'h2',
        componentId: 'c1',
        kind: 'probe',
        actor: 'API Service',
        tagsAdded: ['probe.status.down'],
        tagsRemoved: ['probe.status.up'],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: 32, after: 3000 },
          { key: 'probe.result.error', before: null, after: 'Timeout' },
        ],
        createdAt: new Date(t1).toISOString(),
      },
      {
        id: 'h1',
        componentId: 'c1',
        kind: 'probe',
        actor: 'API Service',
        tagsAdded: ['probe.status.up'],
        tagsRemoved: [],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: null, after: 32 },
          { key: 'probe.result.kind', before: null, after: 'http' },
        ],
        createdAt: new Date(t0).toISOString(),
      },
    ]

    const visuals = buildNodeHistoryVisuals({
      entries,
      currentTagSlugs: ['probe.status.up', 'critical'],
      currentCustomFields: {
        'probe.result.latency_ms': 28,
        'probe.result.kind': 'http',
      },
      fieldDefs: [],
      tags: sampleTags,
      nowMs: now,
      maxBeats: 12,
    })

    // Grouped `probe.status` track + standalone `critical` tag track
    const probeTrack = visuals.tagTracks.find(
      (t) => t.kind === 'group' && t.group === 'probe.status',
    )
    expect(probeTrack).toBeDefined()
    expect(
      probeTrack?.beats.some((b) =>
        b.activeTags.some((t) => t.slug === 'probe.status.down'),
      ),
    ).toBe(true)
    expect(
      probeTrack?.beats.some((b) =>
        b.activeTags.some((t) => t.slug === 'probe.status.up'),
      ),
    ).toBe(true)
    expect(probeTrack?.members.map((m) => m.slug)).toEqual([
      'probe.status.down',
      'probe.status.up',
    ])
    // Exact duration split across 30 min window: 20 min up (66.7%), 10 min down (33.3%)
    const upMember = probeTrack?.members.find((m) => m.slug === 'probe.status.up')
    const downMember = probeTrack?.members.find(
      (m) => m.slug === 'probe.status.down',
    )
    expect(upMember?.activePct).toBeCloseTo(66.7, 1)
    expect(downMember?.activePct).toBeCloseTo(33.3, 1)
    expect(probeTrack?.nonePct).toBe(0)

    const criticalTrack = visuals.tagTracks.find(
      (t) => t.kind === 'tag' && t.tagSlug === 'critical',
    )
    expect(criticalTrack).toBeDefined()

    // Numeric chart track for latency_ms
    const latencyTrack = visuals.numericTracks.find(
      (t) => t.key === 'probe.result.latency_ms',
    )
    expect(latencyTrack).toBeDefined()
    expect(latencyTrack?.min).toBe(28)
    expect(latencyTrack?.max).toBe(3000)
    expect(latencyTrack?.latest).toBe(28)
    expect(latencyTrack?.points.length).toBeGreaterThanOrEqual(3)

    // Home Assistant state bar for probe.result.error: (unset) -> Timeout -> (unset)
    const errorTrack = visuals.textTracks.find(
      (t) => t.key === 'probe.result.error',
    )
    expect(errorTrack).toBeDefined()
    expect(errorTrack?.segments.map((s) => s.value)).toEqual([
      '(unset)',
      'Timeout',
      '(unset)',
    ])
    const totalPct = errorTrack!.segments.reduce((s, x) => s + x.pct, 0)
    expect(Math.round(totalPct)).toBe(100)
  })

  it('captures simultaneous tags from the same group on a single beat rectangle', () => {
    const t0 = Date.parse('2026-12-16T16:00:00.000Z')
    const now = Date.parse('2026-12-16T16:10:00.000Z')

    const visuals = buildNodeHistoryVisuals({
      entries: [
        {
          id: 'h1',
          componentId: 'c1',
          kind: 'tags',
          actor: 'admin',
          tagsAdded: ['probe.status.up', 'probe.status.down'],
          tagsRemoved: [],
          fieldChanges: [],
          createdAt: new Date(t0).toISOString(),
        },
      ],
      currentTagSlugs: ['probe.status.up', 'probe.status.down'],
      currentCustomFields: {},
      fieldDefs: [],
      tags: sampleTags,
      nowMs: now,
      maxBeats: 12,
    })

    const track = visuals.tagTracks.find((t) => t.group === 'probe.status')
    expect(track).toBeDefined()
    expect(track?.hasOverlap).toBe(true)
    expect(track?.beats.every((b) => b.activeTags.length === 2)).toBe(true)
    expect(track?.beats.every((b) => b.hasSimultaneous)).toBe(true)
    expect(track?.beats[0]?.activeTags.map((t) => t.color)).toEqual([
      '#ef4444',
      '#16a34a',
    ])
  })

  it('clips tag beats, numeric charts, and HA state bars to a custom from/to window', () => {
    const t0 = Date.parse('2026-12-16T16:00:00.000Z')
    const t1 = Date.parse('2026-12-16T16:10:00.000Z')
    const t2 = Date.parse('2026-12-16T16:20:00.000Z')
    const now = Date.parse('2026-12-16T16:30:00.000Z')

    const entries: ReadonlyArray<ComponentHistoryEntry> = [
      {
        id: 'h3',
        componentId: 'c1',
        kind: 'probe',
        actor: 'probe',
        tagsAdded: ['probe.status.up'],
        tagsRemoved: ['probe.status.down'],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: 3000, after: 28 },
          { key: 'probe.result.error', before: 'Timeout', after: null },
        ],
        createdAt: new Date(t2).toISOString(),
      },
      {
        id: 'h2',
        componentId: 'c1',
        kind: 'probe',
        actor: 'probe',
        tagsAdded: ['probe.status.down'],
        tagsRemoved: ['probe.status.up'],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: 32, after: 3000 },
          { key: 'probe.result.error', before: null, after: 'Timeout' },
        ],
        createdAt: new Date(t1).toISOString(),
      },
      {
        id: 'h1',
        componentId: 'c1',
        kind: 'created',
        actor: 'admin',
        tagsAdded: ['probe.status.up'],
        tagsRemoved: [],
        fieldChanges: [
          { key: 'probe.result.latency_ms', before: null, after: 32 },
        ],
        createdAt: new Date(t0).toISOString(),
      },
    ]

    // Focus strictly on the outage slice [16:11, 16:19]
    const winStart = Date.parse('2026-12-16T16:11:00.000Z')
    const winEnd = Date.parse('2026-12-16T16:19:00.000Z')
    const sliced = buildNodeHistoryVisuals({
      entries,
      currentTagSlugs: ['probe.status.up'],
      currentCustomFields: { 'probe.result.latency_ms': 28 },
      fieldDefs: [],
      tags: sampleTags,
      nowMs: now,
      windowStartMs: winStart,
      windowEndMs: winEnd,
      maxBeats: 16,
    })

    expect(sliced.rangeStartMs).toBe(winStart)
    expect(sliced.rangeEndMs).toBe(winEnd)

    const probeTrack = sliced.tagTracks.find((t) => t.group === 'probe.status')
    expect(
      probeTrack?.beats.every(
        (b) =>
          b.activeTags.length === 1 &&
          b.activeTags[0]?.slug === 'probe.status.down',
      ),
    ).toBe(true)

    const latencyTrack = sliced.numericTracks.find(
      (t) => t.key === 'probe.result.latency_ms',
    )
    expect(latencyTrack?.min).toBe(3000)
    expect(latencyTrack?.max).toBe(3000)
    expect(latencyTrack?.latest).toBe(3000)

    const errorTrack = sliced.textTracks.find(
      (t) => t.key === 'probe.result.error',
    )
    expect(errorTrack?.segments.map((s) => s.value)).toEqual(['Timeout'])
    expect(errorTrack?.latest).toBe('Timeout')

    // Preset resolution sanity check
    const r1h = resolveHistoryRange('1h', now)
    expect(r1h.startMs).toBe(now - 3_600_000)
    expect(r1h.endMs).toBe(now)
    const rLastMonth = resolveHistoryRange('last_month', now)
    expect(new Date(rLastMonth.startMs!).getMonth()).toBe(10) // November (0-indexed)
    expect(new Date(rLastMonth.startMs!).getDate()).toBe(1)
    expect(new Date(rLastMonth.endMs!).getMonth()).toBe(11) // December 1st 00:00
    expect(new Date(rLastMonth.endMs!).getDate()).toBe(1)
    expect(resolveHistoryRange('all', now)).toEqual({
      startMs: null,
      endMs: null,
    })
  })
})
