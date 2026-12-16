import { describe, expect, it } from 'vitest'
import {
  diffCustomFields,
  diffTagSlugs,
  shouldRecordProbeHistory,
} from './history'

describe('node history diffing & probe throttling', () => {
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

  it('suppresses routine probe heartbeat jitter while keeping meaningful changes', () => {
    const now = '2026-12-16T17:05:00.000Z'
    const twoMinAgo = '2026-12-16T17:03:00.000Z'
    const twentyMinAgo = '2026-12-16T16:45:00.000Z'

    // Minor latency jitter + checked_at 2m later -> skip
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: twoMinAgo, after: now },
          { key: 'probe.result.latency_ms', before: 30, after: 33 },
        ],
        lastRecordedAtIso: twoMinAgo,
        nowIso: now,
      }),
    ).toBe(false)

    // Significant latency spike (+40ms, >20%) -> record
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: twoMinAgo, after: now },
          { key: 'probe.result.latency_ms', before: 30, after: 70 },
        ],
        lastRecordedAtIso: twoMinAgo,
        nowIso: now,
      }),
    ).toBe(true)

    // Tag transition -> always record
    expect(
      shouldRecordProbeHistory({
        tagChanged: true,
        fieldChanges: [],
        lastRecordedAtIso: twoMinAgo,
        nowIso: now,
      }),
    ).toBe(true)

    // Periodic heartbeat after >= 15m -> record
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: twentyMinAgo, after: now },
        ],
        lastRecordedAtIso: twentyMinAgo,
        nowIso: now,
      }),
    ).toBe(true)
  })
})
