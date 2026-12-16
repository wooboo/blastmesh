import type {
  ComponentHistoryEntry,
  CustomFieldDef,
  CustomFieldsMap,
  CustomFieldValue,
} from './schema'

export type ProbeBeatStatus = 'up' | 'degraded' | 'down' | 'unknown'

export interface UptimeBeat {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly status: ProbeBeatStatus
  readonly active: boolean
  readonly label: string
}

export interface TagHistoryTrack {
  readonly id: string
  readonly title: string
  readonly kind: 'probe-status' | 'tag'
  readonly tagSlug: string | null
  readonly uptimePct: number
  readonly beats: ReadonlyArray<UptimeBeat>
}

export interface NumericPoint {
  readonly ts: number
  readonly value: number
}

export interface NumericPropertyTrack {
  readonly key: string
  readonly label: string
  readonly points: ReadonlyArray<NumericPoint>
  readonly min: number
  readonly max: number
  readonly avg: number
  readonly latest: number
}

export interface StateSegment {
  readonly value: string
  readonly startMs: number
  readonly endMs: number
  readonly durationMs: number
  readonly pct: number
}

export interface TextPropertyTrack {
  readonly key: string
  readonly label: string
  readonly segments: ReadonlyArray<StateSegment>
  readonly latest: string
}

export interface NodeHistoryVisuals {
  readonly rangeStartMs: number
  readonly rangeEndMs: number
  readonly tagTracks: ReadonlyArray<TagHistoryTrack>
  readonly numericTracks: ReadonlyArray<NumericPropertyTrack>
  readonly textTracks: ReadonlyArray<TextPropertyTrack>
}

const PROBE_STATUS_SLUGS = new Set([
  'probe-up',
  'probe-degraded',
  'probe-down',
])

function isCheckedAtKey(key: string): boolean {
  return key === 'probe_checked_at' || key.endsWith('.checked_at')
}

function classifyProbeStatus(tags: ReadonlySet<string>): ProbeBeatStatus {
  if (tags.has('probe-down')) return 'down'
  if (tags.has('probe-degraded')) return 'degraded'
  if (tags.has('probe-up')) return 'up'
  return 'unknown'
}

function formatStateValue(v: CustomFieldValue | null): string {
  if (v === null) return '(unset)'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  return String(v)
}

interface StatePoint {
  readonly ts: number
  readonly tags: ReadonlySet<string>
  readonly fields: Record<string, CustomFieldValue>
}

/**
 * Reconstruct chronological snapshots from history entries (newest-first or any order)
 * anchored to the component's current state, then project into:
 * 1. Uptime Kuma-style heartbeat tracks for probe status & individual tags
 * 2. Numeric time-series tracks for SVG charts
 * 3. Home Assistant-style contiguous horizontal state bars for text/boolean properties
 */
export function buildNodeHistoryVisuals(params: {
  readonly entries: ReadonlyArray<ComponentHistoryEntry>
  readonly currentTagSlugs: ReadonlyArray<string>
  readonly currentCustomFields: CustomFieldsMap
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly nowMs?: number
  readonly maxBeats?: number
}): NodeHistoryVisuals {
  const nowMs = params.nowMs ?? Date.now()
  const maxBeats = params.maxBeats ?? 36
  const defByKey = new Map(params.fieldDefs.map((f) => [f.key, f]))

  // Sort entries oldest -> newest
  const asc = [...params.entries].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )

  // Walk backwards from current state to reconstruct the exact state before each entry
  const pointsReversed: Array<StatePoint> = []
  let cursorTags = new Set<string>(params.currentTagSlugs)
  let cursorFields: Record<string, CustomFieldValue> = {
    ...params.currentCustomFields,
  }

  for (let i = asc.length - 1; i >= 0; i--) {
    const entry = asc[i]!
    const ts = Date.parse(entry.createdAt)
    const safeTs = Number.isNaN(ts) ? nowMs : ts

    // State AFTER this entry was applied
    pointsReversed.push({
      ts: safeTs,
      tags: new Set(cursorTags),
      fields: { ...cursorFields },
    })

    // Invert entry to get state BEFORE this entry
    for (const added of entry.tagsAdded) cursorTags.delete(added)
    for (const removed of entry.tagsRemoved) cursorTags.add(removed)
    for (const ch of entry.fieldChanges) {
      if (ch.before === null) {
        delete cursorFields[ch.key]
      } else {
        cursorFields[ch.key] = ch.before
      }
    }
  }

  const timeline: Array<StatePoint> = pointsReversed.reverse()

  if (timeline.length === 0) {
    // No history rows yet — synthesize a single current snapshot so current state is visible
    timeline.push({
      ts: nowMs - 60_000,
      tags: new Set(params.currentTagSlugs),
      fields: { ...params.currentCustomFields },
    })
  }

  const rangeStartMs = timeline[0]!.ts
  const rangeEndMs = Math.max(nowMs, timeline[timeline.length - 1]!.ts + 1_000)
  const totalDurationMs = Math.max(1, rangeEndMs - rangeStartMs)

  // Helper: state at any timestamp t (latest point with ts <= t)
  function stateAt(t: number): StatePoint {
    let chosen = timeline[0]!
    for (const pt of timeline) {
      if (pt.ts <= t) chosen = pt
      else break
    }
    return chosen
  }

  // --- 1. Uptime Kuma Tag Tracks ---
  const allSeenTags = new Set<string>(params.currentTagSlugs)
  for (const e of asc) {
    for (const t of e.tagsAdded) allSeenTags.add(t)
    for (const t of e.tagsRemoved) allSeenTags.add(t)
  }

  const hasProbeTags = Array.from(allSeenTags).some((s) =>
    PROBE_STATUS_SLUGS.has(s),
  )

  // Decide beat slots: if we have <= maxBeats discrete points and > 1, show time-bucketed
  // beats across [rangeStartMs, rangeEndMs] so duration proportions match Uptime Kuma!
  const beatCount = Math.min(
    maxBeats,
    Math.max(12, Math.min(maxBeats, timeline.length * 2)),
  )
  const slotMs = totalDurationMs / beatCount

  const tagTracks: Array<TagHistoryTrack> = []

  if (hasProbeTags) {
    const beats: Array<UptimeBeat> = []
    let upCount = 0
    for (let i = 0; i < beatCount; i++) {
      const startMs = Math.round(rangeStartMs + i * slotMs)
      const endMs = Math.round(rangeStartMs + (i + 1) * slotMs)
      const sampleMs = Math.min(rangeEndMs, startMs + slotMs * 0.5)
      // Check worst status inside this bucket (so brief outages aren't hidden by sampling!)
      let status = classifyProbeStatus(stateAt(sampleMs).tags)
      for (const pt of timeline) {
        if (pt.ts >= startMs && pt.ts <= endMs) {
          const s = classifyProbeStatus(pt.tags)
          if (s === 'down') {
            status = 'down'
          } else if (s === 'degraded' && status !== 'down') {
            status = 'degraded'
          } else if (s === 'up' && status === 'unknown') {
            status = 'up'
          }
        }
      }
      if (status === 'up') upCount += 1
      beats.push({
        id: `probe-${i}`,
        startMs,
        endMs,
        status,
        active: status === 'up',
        label:
          status === 'up'
            ? 'Probe Up'
            : status === 'degraded'
              ? 'Probe Degraded'
              : status === 'down'
                ? 'Probe Down'
                : 'No status',
      })
    }
    tagTracks.push({
      id: '__probe_status__',
      title: 'Probe Status',
      kind: 'probe-status',
      tagSlug: null,
      uptimePct: Math.round((upCount / beatCount) * 1000) / 10,
      beats,
    })
  }

  // Individual non-probe tags that changed or exist on the node
  const otherTags = Array.from(allSeenTags)
    .filter((s) => !PROBE_STATUS_SLUGS.has(s))
    .sort()

  for (const slug of otherTags) {
    const beats: Array<UptimeBeat> = []
    let activeCount = 0
    for (let i = 0; i < beatCount; i++) {
      const startMs = Math.round(rangeStartMs + i * slotMs)
      const endMs = Math.round(rangeStartMs + (i + 1) * slotMs)
      const sampleMs = Math.min(rangeEndMs, startMs + slotMs * 0.5)
      const active = stateAt(sampleMs).tags.has(slug)
      if (active) activeCount += 1
      beats.push({
        id: `${slug}-${i}`,
        startMs,
        endMs,
        status: active ? 'up' : 'unknown',
        active,
        label: active ? `${slug} (active)` : `${slug} (absent)`,
      })
    }
    tagTracks.push({
      id: `tag-${slug}`,
      title: slug,
      kind: 'tag',
      tagSlug: slug,
      uptimePct: Math.round((activeCount / beatCount) * 1000) / 10,
      beats,
    })
  }

  // --- 2. Numeric & Text Property Tracks ---
  const allKeys = new Set<string>(Object.keys(params.currentCustomFields))
  for (const e of asc) {
    for (const ch of e.fieldChanges) {
      allKeys.add(ch.key)
    }
  }

  const numericTracks: Array<NumericPropertyTrack> = []
  const textTracks: Array<TextPropertyTrack> = []

  for (const key of Array.from(allKeys).sort()) {
    if (isCheckedAtKey(key)) continue
    const def = defByKey.get(key)
    const label = def?.label ?? key

    // Collect numeric samples from history changes + current value
    const numericPoints: Array<NumericPoint> = []
    let sawNonNumeric = false
    let sawNumeric = false

    for (const pt of timeline) {
      const val = pt.fields[key]
      if (val === undefined) continue
      if (typeof val === 'number' && Number.isFinite(val)) {
        sawNumeric = true
        const last = numericPoints[numericPoints.length - 1]
        if (!last || last.ts !== pt.ts) {
          numericPoints.push({ ts: pt.ts, value: val })
        }
      } else {
        sawNonNumeric = true
      }
    }

    const isNumericTrack =
      (def?.fieldType === 'number' || (sawNumeric && !sawNonNumeric)) &&
      numericPoints.length > 0

    if (isNumericTrack) {
      // Append current live value at rangeEndMs if different timestamp so chart reaches "now"
      const curVal = params.currentCustomFields[key]
      if (
        typeof curVal === 'number' &&
        Number.isFinite(curVal) &&
        numericPoints[numericPoints.length - 1]!.ts < rangeEndMs
      ) {
        numericPoints.push({ ts: rangeEndMs, value: curVal })
      }
      const values = numericPoints.map((p) => p.value)
      const min = Math.min(...values)
      const max = Math.max(...values)
      const avg =
        Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) /
        10
      numericTracks.push({
        key,
        label,
        points: numericPoints,
        min,
        max,
        avg,
        latest: values[values.length - 1]!,
      })
      continue
    }

    // Build contiguous Home Assistant-style horizontal state segments
    const rawSegments: Array<{
      value: string
      startMs: number
      endMs: number
    }> = []

    for (let i = 0; i < timeline.length; i++) {
      const pt = timeline[i]!
      const nextTs = i + 1 < timeline.length ? timeline[i + 1]!.ts : rangeEndMs
      const endMs = Math.max(pt.ts, nextTs)
      const rawVal = pt.fields[key] ?? null
      const formatted = formatStateValue(rawVal)

      const prev = rawSegments[rawSegments.length - 1]
      if (prev && prev.value === formatted) {
        prev.endMs = endMs
      } else {
        rawSegments.push({ value: formatted, startMs: pt.ts, endMs })
      }
    }

    // Skip keys that were always "(unset)"
    if (rawSegments.every((s) => s.value === '(unset)')) continue

    const segments: Array<StateSegment> = rawSegments.map((s) => {
      const durationMs = Math.max(0, s.endMs - s.startMs)
      return {
        ...s,
        durationMs,
        pct: Math.max(0, (durationMs / totalDurationMs) * 100),
      }
    })

    textTracks.push({
      key,
      label,
      segments,
      latest: segments[segments.length - 1]?.value ?? '(unset)',
    })
  }

  return {
    rangeStartMs,
    rangeEndMs,
    tagTracks,
    numericTracks,
    textTracks,
  }
}
