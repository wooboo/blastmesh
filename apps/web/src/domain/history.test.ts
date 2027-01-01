import { describe, expect, it } from 'vitest'
import {
  diffCustomFields,
  diffTagSlugs,
  isSample,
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
    const thirtySecAgo = '2026-12-16T17:04:30.000Z'
    const fiveMinAgo = '2026-12-16T17:00:00.000Z'

    // Minor latency jitter + checked_at 30s later -> skip
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: thirtySecAgo, after: now },
          { key: 'probe.result.latency_ms', before: 30, after: 33 },
        ],
        lastRecordedAtIso: thirtySecAgo,
        nowIso: now,
      }),
    ).toBe(false)

    // Significant latency spike (+40ms, >15%) -> record
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: thirtySecAgo, after: now },
          { key: 'probe.result.latency_ms', before: 30, after: 70 },
        ],
        lastRecordedAtIso: thirtySecAgo,
        nowIso: now,
      }),
    ).toBe(true)

    // Tag transition -> always record
    expect(
      shouldRecordProbeHistory({
        tagChanged: true,
        fieldChanges: [],
        lastRecordedAtIso: thirtySecAgo,
        nowIso: now,
      }),
    ).toBe(true)

    // Periodic heartbeat after >= 2m -> record
    expect(
      shouldRecordProbeHistory({
        tagChanged: false,
        fieldChanges: [
          { key: 'probe.result.checked_at', before: fiveMinAgo, after: now },
        ],
        lastRecordedAtIso: fiveMinAgo,
        nowIso: now,
      }),
    ).toBe(true)
  })

  it('tells measurements from changes worth keeping', () => {
    const entry = (key: string) => ({
      kind: 'probe' as const,
      tagsAdded: [],
      tagsRemoved: [],
      fieldChanges: [
        { key: 'probe.result.checked_at', before: 'a', after: 'b' },
        { key, before: 1, after: 2 },
      ],
    })
    expect(isSample(entry('probe.result.latency_ms'))).toBe(true)
    expect(isSample(entry('probe.result.http_status'))).toBe(false)
    expect(isSample({ ...entry('probe.result.latency_ms'), tagsAdded: ['x'] })).toBe(false)
  })
})
