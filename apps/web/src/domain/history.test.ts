import { describe, expect, it } from 'vitest'
import {
  diffCustomFields,
  diffTagSlugs,
  limitChanges,
  MAX_LISTED_CHANGES,
  withoutMeasurements,
} from './history'

describe('node history diffing', () => {
  it('computes tag and custom field diffs accurately', () => {
    expect(diffTagSlugs(['a', 'b'], ['b', 'c'])).toEqual({
      added: ['c'],
      removed: ['a'],
    })

    expect(
      diffCustomFields(
        { 'net.ip': '192.0.2.1', 'probe.result.latency_ms': 20, old_key: 'x' },
        { 'net.ip': '192.0.2.1', 'probe.result.latency_ms': 85, new_key: true },
      ),
    ).toEqual([
      { key: 'new_key', before: null, after: true },
      { key: 'old_key', before: 'x', after: null },
      { key: 'probe.result.latency_ms', before: 20, after: 85 },
    ])
  })

  it('tells measurements from changes', () => {
    const change = (key: string) => ({ key, before: 1, after: 2 })
    const kept = withoutMeasurements(
      [
        'probe.result.latency_ms',
        'probe.result.checked_at',
        'checkin.last_at',
        'checkin.backup.last_at',
        'probe.result.http_status',
        'checkin.backup.duration_seconds',
      ].map(change),
    )
    expect(kept.map((ch) => ch.key)).toEqual([
      'probe.result.http_status',
      'checkin.backup.duration_seconds',
    ])
  })

  it('lists the newest changes and says since when they are complete', () => {
    const entries = Array.from({ length: MAX_LISTED_CHANGES + 5 }, (_, i) => ({
      createdAt: new Date(i * 1000).toISOString(),
    }))
    expect(limitChanges(entries.slice(5)).completeFromMs).toBeNull()
    const limited = limitChanges(entries)
    expect(limited.entries).toHaveLength(MAX_LISTED_CHANGES)
    expect(limited.completeFromMs).toBe(5000)
  })
})
