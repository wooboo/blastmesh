import { describe, expect, it } from 'vitest'
import type { ComponentHistoryEntry } from './schema'
import { buildNodeHistoryVisuals } from './history-timeline'

describe('buildNodeHistoryVisuals', () => {
  it('builds Uptime Kuma beats, numeric chart points, and HA horizontal state segments', () => {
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
        tagsAdded: ['probe-up'],
        tagsRemoved: ['probe-down'],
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
        tagsAdded: ['probe-down'],
        tagsRemoved: ['probe-up'],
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
        tagsAdded: ['probe-up'],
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
      currentTagSlugs: ['probe-up', 'critical'],
      currentCustomFields: {
        'probe.result.latency_ms': 28,
        'probe.result.kind': 'http',
      },
      fieldDefs: [],
      nowMs: now,
      maxBeats: 12,
    })

    // Uptime Kuma composite Probe Status track + individual "critical" tag track
    const probeTrack = visuals.tagTracks.find((t) => t.kind === 'probe-status')
    expect(probeTrack).toBeDefined()
    expect(probeTrack?.beats.some((b) => b.status === 'down')).toBe(true)
    expect(probeTrack?.beats.some((b) => b.status === 'up')).toBe(true)
    expect(probeTrack?.uptimePct).toBeGreaterThan(0)
    expect(probeTrack?.uptimePct).toBeLessThan(100)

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
})
