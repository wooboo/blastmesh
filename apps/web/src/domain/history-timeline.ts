import { parseFieldKey } from './field-groups'
import { isCheckedAtKey } from './history'
import type {
  CustomFieldDef,
  CustomFieldsMap,
  CustomFieldValue,
  HistoryChange,
  SeriesPoint,
  TagItem,
} from './schema'

export interface BeatTagItem {
  readonly slug: string
  readonly name: string
  readonly leaf: string
  readonly color: string
}

export interface UptimeBeat {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly active: boolean
  readonly activeTags: ReadonlyArray<BeatTagItem>
  readonly hasSimultaneous: boolean
  readonly label: string
  /** False before the history starts: nothing is known about that time. */
  readonly isRecorded: boolean
}

export interface TagGroupMemberSummary {
  readonly slug: string
  readonly name: string
  readonly leaf: string
  readonly color: string
  readonly activePct: number
  readonly durationMs: number
}

export interface TagHistoryTrack {
  readonly id: string
  readonly title: string
  readonly kind: 'group' | 'tag'
  readonly group: string | null
  readonly tagSlug: string | null
  readonly activePct: number
  readonly nonePct: number
  readonly hasOverlap: boolean
  readonly members: ReadonlyArray<TagGroupMemberSummary>
  readonly beats: ReadonlyArray<UptimeBeat>
}

export interface NumericPoint {
  readonly ts: number
  readonly value: number
  /** Lowest and highest value behind an average. */
  readonly min?: number
  readonly max?: number
  /** Nothing was measured right before it. */
  readonly isAfterBreak?: boolean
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

/** Value of a text property before the history starts. */
export const NO_RECORD = '(no record)'
export const UNSET = '(unset)'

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

/** Measurements as a chart; null when there are none. */
export function buildSeriesTrack(
  key: string,
  label: string,
  series: ReadonlyArray<SeriesPoint>,
): NumericPropertyTrack | null {
  const points = series.flatMap(([ts, value, min, max], i): ReadonlyArray<NumericPoint> =>
    value === null
      ? []
      : [
          {
            ts,
            value,
            min: min ?? value,
            max: max ?? value,
            isAfterBreak: series[i - 1]?.[1] === null,
          },
        ],
  )
  if (points.length === 0) return null
  const avg = points.reduce((sum, p) => sum + p.value, 0) / points.length
  return {
    key,
    label,
    points,
    min: points.reduce((a, p) => Math.min(a, p.min ?? p.value), Infinity),
    max: points.reduce((a, p) => Math.max(a, p.max ?? p.value), -Infinity),
    avg: Math.round(avg * 10) / 10,
    latest: points.at(-1)!.value,
  }
}

export type HistoryRangePreset =
  | '15m'
  | '1h'
  | '6h'
  | '24h'
  | 'today'
  | 'yesterday'
  | '7d'
  | '30d'
  | 'last_month'
  | 'all'
  | 'custom'

export interface HistoryRangePresetDef {
  readonly id: Exclude<HistoryRangePreset, 'custom'>
  readonly label: string
  readonly title: string
}

export const HISTORY_RANGE_PRESETS: ReadonlyArray<HistoryRangePresetDef> = [
  { id: '15m', label: '15m', title: 'Last 15 minutes' },
  { id: '1h', label: '1h', title: 'Last 1 hour' },
  { id: '6h', label: '6h', title: 'Last 6 hours' },
  { id: '24h', label: '24h', title: 'Last 24 hours' },
  { id: 'today', label: 'Today', title: 'Since start of today' },
  { id: 'yesterday', label: 'Yesterday', title: 'Full day yesterday' },
  { id: '7d', label: '7d', title: 'Last 7 days' },
  { id: '30d', label: '30d', title: 'Last 30 days' },
  { id: 'last_month', label: 'Last month', title: 'Previous calendar month' },
  { id: 'all', label: 'All', title: 'All recorded history' },
]

export function resolveHistoryRange(
  preset: HistoryRangePreset,
  nowMs: number,
  customStartMs?: number | null,
  customEndMs?: number | null,
): { readonly startMs: number | null; readonly endMs: number | null } {
  const MIN = 60_000
  const HOUR = 60 * MIN
  const DAY = 24 * HOUR

  switch (preset) {
    case '15m':
      return { startMs: nowMs - 15 * MIN, endMs: nowMs }
    case '1h':
      return { startMs: nowMs - HOUR, endMs: nowMs }
    case '6h':
      return { startMs: nowMs - 6 * HOUR, endMs: nowMs }
    case '24h':
      return { startMs: nowMs - DAY, endMs: nowMs }
    case 'today': {
      const start = new Date(nowMs)
      start.setHours(0, 0, 0, 0)
      return { startMs: start.getTime(), endMs: nowMs }
    }
    case 'yesterday': {
      const end = new Date(nowMs)
      end.setHours(0, 0, 0, 0)
      const start = new Date(end.getTime())
      start.setDate(start.getDate() - 1)
      return { startMs: start.getTime(), endMs: end.getTime() }
    }
    case '7d':
      return { startMs: nowMs - 7 * DAY, endMs: nowMs }
    case '30d':
      return { startMs: nowMs - 30 * DAY, endMs: nowMs }
    case 'last_month': {
      const end = new Date(nowMs)
      end.setDate(1)
      end.setHours(0, 0, 0, 0)
      const start = new Date(
        end.getFullYear(),
        end.getMonth() - 1,
        1,
        0,
        0,
        0,
        0,
      )
      return { startMs: start.getTime(), endMs: end.getTime() }
    }
    case 'custom': {
      const start =
        typeof customStartMs === 'number' && Number.isFinite(customStartMs)
          ? customStartMs
          : null
      const end =
        typeof customEndMs === 'number' && Number.isFinite(customEndMs)
          ? customEndMs
          : null
      if (start !== null && end !== null && end < start) {
        return { startMs: end, endMs: start }
      }
      return { startMs: start, endMs: end }
    }
    case 'all':
    default:
      return { startMs: null, endMs: null }
  }
}

export interface NodeHistoryVisuals {
  readonly rangeStartMs: number
  readonly rangeEndMs: number
  readonly tagTracks: ReadonlyArray<TagHistoryTrack>
  readonly numericTracks: ReadonlyArray<NumericPropertyTrack>
  readonly textTracks: ReadonlyArray<TextPropertyTrack>
}

const FALLBACK_TAG_PALETTE = [
  '#2563eb',
  '#16a34a',
  '#7c3aed',
  '#0891b2',
  '#d97706',
  '#db2777',
  '#0d9488',
  '#ea580c',
] as const

function fallbackTagColor(slug: string, leaf: string): string {
  const lower = leaf.toLowerCase()
  if (lower === 'up' || lower === 'ok' || lower === 'healthy') return '#16a34a'
  if (lower === 'degraded' || lower === 'warn' || lower === 'warning') {
    return '#d97706'
  }
  if (lower === 'down' || lower === 'error' || lower === 'fail') {
    return '#ef4444'
  }
  let hash = 0
  for (let i = 0; i < slug.length; i++) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  }
  return FALLBACK_TAG_PALETTE[hash % FALLBACK_TAG_PALETTE.length]!
}

function formatStateValue(v: CustomFieldValue | null): string {
  if (v === null) return UNSET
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
  readonly entries: ReadonlyArray<HistoryChange>
  readonly currentTagSlugs: ReadonlyArray<string>
  readonly currentCustomFields: CustomFieldsMap
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly tags?: ReadonlyArray<TagItem>
  readonly nowMs?: number
  readonly maxBeats?: number
  /** Same number of beats whatever the history holds, so that components line up. */
  readonly beatCount?: number
  /** The state before this time is unknown, rather than equal to the oldest known one. */
  readonly recordedFromMs?: number | null
  readonly windowStartMs?: number | null
  readonly windowEndMs?: number | null
}): NodeHistoryVisuals {
  const nowMs = params.nowMs ?? Date.now()
  const maxBeats = params.maxBeats ?? 36
  const defByKey = new Map(params.fieldDefs.map((f) => [f.key, f]))
  const tagMetaBySlug = new Map(
    (params.tags ?? [])
      .filter((t) => t.scope === 'node')
      .map((t) => [t.slug, t]),
  )

  function resolveBeatTag(slug: string): BeatTagItem {
    const parsed = parseFieldKey(slug)
    const def = tagMetaBySlug.get(slug)
    return {
      slug,
      name: def?.name ?? parsed.leaf,
      leaf: parsed.leaf,
      color: def?.color ?? fallbackTagColor(slug, parsed.leaf),
    }
  }

  // Sort entries oldest -> newest
  const asc = [...params.entries].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  )

  // Walk backwards from current state to reconstruct the exact state after each entry
  // and the state immediately prior to the earliest recorded entry.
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

  const startsWithCreation = asc.length > 0 && asc[0]!.kind === 'created'
  const preTimelineState: StatePoint = startsWithCreation
    ? { ts: -Infinity, tags: new Set(), fields: {} }
    : {
        ts: -Infinity,
        tags: new Set(cursorTags),
        fields: { ...cursorFields },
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

  const autoStartMs = timeline[0]!.ts
  const autoEndMs = Math.max(nowMs, timeline[timeline.length - 1]!.ts + 1_000)
  const hasExplicitStart =
    typeof params.windowStartMs === 'number' &&
    Number.isFinite(params.windowStartMs)
  const hasExplicitEnd =
    typeof params.windowEndMs === 'number' &&
    Number.isFinite(params.windowEndMs)

  const rangeStartMs = hasExplicitStart ? params.windowStartMs! : autoStartMs
  const rawEndMs = hasExplicitEnd ? params.windowEndMs! : autoEndMs
  const rangeEndMs = Math.max(rangeStartMs + 1_000, rawEndMs)
  const effectiveNowEndMs = Math.min(rangeEndMs, Math.max(nowMs, autoEndMs))
  const totalDurationMs = Math.max(1, rangeEndMs - rangeStartMs)
  const knownStartMs = Math.max(rangeStartMs, params.recordedFromMs ?? rangeStartMs)

  // Helper: state at any timestamp t (latest point with ts <= t, or preTimelineState if before earliest point)
  function stateAt(t: number): StatePoint {
    if (t < timeline[0]!.ts) {
      return preTimelineState
    }
    let chosen = timeline[0]!
    for (const pt of timeline) {
      if (pt.ts <= t) chosen = pt
      else break
    }
    return chosen
  }

  const entriesInWindow = asc.filter((e) => {
    const ts = Date.parse(e.createdAt)
    return !Number.isNaN(ts) && ts >= rangeStartMs && ts <= rangeEndMs
  })

  // --- 1. Uptime Kuma Tag Tracks (grouped by dot-prefix `<group>.<tag>.<status>` + standalone tags) ---
  const allSeenTags = new Set<string>(params.currentTagSlugs)
  for (const t of stateAt(knownStartMs).tags) allSeenTags.add(t)
  for (const t of stateAt(effectiveNowEndMs).tags) allSeenTags.add(t)
  for (const e of entriesInWindow) {
    for (const t of e.tagsAdded) allSeenTags.add(t)
    for (const t of e.tagsRemoved) allSeenTags.add(t)
  }

  const timelineInWindow = timeline.filter(
    (pt) => pt.ts >= rangeStartMs && pt.ts <= rangeEndMs,
  )

  const beatCount = params.beatCount ?? Math.min(
    maxBeats,
    Math.max(
      hasExplicitStart || hasExplicitEnd ? 24 : 12,
      Math.min(maxBeats, Math.max(timelineInWindow.length, timeline.length) * 2),
    ),
  )
  const slotMs = totalDurationMs / beatCount

  const groupedSlugs = new Map<string, Array<string>>()
  const standaloneSlugs: Array<string> = []

  for (const slug of Array.from(allSeenTags).sort()) {
    const parsed = parseFieldKey(slug)
    if (parsed.group !== null) {
      const list = groupedSlugs.get(parsed.group) ?? []
      list.push(slug)
      groupedSlugs.set(parsed.group, list)
    } else {
      standaloneSlugs.push(slug)
    }
  }

  const tagTracks: Array<TagHistoryTrack> = []

  // Grouped tracks first (sorted by dot-prefix group, e.g. `probe.http`, `probe.status`)
  const sortedGroupNames = Array.from(groupedSlugs.keys()).sort((a, b) =>
    a.localeCompare(b),
  )

  // Build windowed state intervals spanning [rangeStartMs, effectiveNowEndMs]
  // used both for exact tag duration percentages and for property timelines
  const windowedStates: Array<StatePoint> = []
  const startState = stateAt(knownStartMs)
  if (knownStartMs <= effectiveNowEndMs) {
    windowedStates.push({
      ts: knownStartMs,
      tags: startState.tags,
      fields: startState.fields,
    })
    for (const pt of timelineInWindow) {
      if (pt.ts > knownStartMs && pt.ts <= effectiveNowEndMs) {
        windowedStates.push(pt)
      }
    }
  }
  const knownSpanMs = Math.max(0, effectiveNowEndMs - knownStartMs)

  for (const groupName of sortedGroupNames) {
    const memberSlugs = groupedSlugs.get(groupName)!
    const memberMeta = new Map(
      memberSlugs.map((slug) => [slug, resolveBeatTag(slug)]),
    )
    const memberDurationMs = new Map<string, number>(
      memberSlugs.map((slug) => [slug, 0]),
    )
    let anyActiveDurationMs = 0
    let noneDurationMs = 0
    for (let i = 0; i < windowedStates.length; i++) {
      const pt = windowedStates[i]!
      const nextTs =
        i + 1 < windowedStates.length
          ? windowedStates[i + 1]!.ts
          : effectiveNowEndMs
      const segMs = Math.max(0, nextTs - pt.ts)
      if (segMs === 0) continue
      let matchedAny = false
      for (const slug of memberSlugs) {
        if (pt.tags.has(slug)) {
          memberDurationMs.set(slug, (memberDurationMs.get(slug) ?? 0) + segMs)
          matchedAny = true
        }
      }
      if (matchedAny) anyActiveDurationMs += segMs
      else noneDurationMs += segMs
    }

    const beats: Array<UptimeBeat> = []
    let trackHasOverlap = false

    for (let i = 0; i < beatCount; i++) {
      const startMs = Math.round(rangeStartMs + i * slotMs)
      const endMs = Math.round(rangeStartMs + (i + 1) * slotMs)
      const activeSet = new Set<string>()
      let hasSimultaneous = false
      const isRecorded = startMs <= effectiveNowEndMs && endMs > knownStartMs

      if (isRecorded) {
        const checkTags = (tagSet: ReadonlySet<string>) => {
          let countHere = 0
          for (const slug of memberSlugs) {
            if (tagSet.has(slug)) {
              activeSet.add(slug)
              countHere += 1
            }
          }
          if (countHere >= 2) hasSimultaneous = true
        }

        const sampleMs = Math.max(
          knownStartMs,
          Math.min(effectiveNowEndMs, startMs + slotMs * 0.5),
        )
        checkTags(stateAt(Math.max(knownStartMs, startMs)).tags)
        checkTags(stateAt(sampleMs).tags)
        for (const pt of timelineInWindow) {
          if (pt.ts >= startMs && pt.ts <= Math.min(endMs, effectiveNowEndMs)) {
            checkTags(pt.tags)
          }
        }
      }

      if (hasSimultaneous) trackHasOverlap = true
      const activeTags = memberSlugs
        .filter((s) => activeSet.has(s))
        .map((s) => memberMeta.get(s)!)

      const label = !isRecorded
        ? 'No record'
        : activeTags.length === 0
          ? 'No status'
          : activeTags.length === 1
            ? activeTags[0]!.name
            : hasSimultaneous
              ? activeTags.map((t) => t.name).join(' + ')
              : activeTags.map((t) => t.name).join(' → ')

      beats.push({
        id: `grp-${groupName}-${i}`,
        startMs,
        endMs,
        active: activeTags.length > 0,
        activeTags,
        hasSimultaneous,
        label,
        isRecorded,
      })
    }

    const denomMs = Math.max(1, knownSpanMs)
    const members: Array<TagGroupMemberSummary> = memberSlugs.map((slug) => {
      const meta = memberMeta.get(slug)!
      const durationMs = memberDurationMs.get(slug) ?? 0
      return {
        ...meta,
        durationMs,
        activePct:
          knownSpanMs > 0
            ? Math.round((durationMs / denomMs) * 1000) / 10
            : 0,
      }
    })

    tagTracks.push({
      id: `group-${groupName}`,
      title: groupName,
      kind: 'group',
      group: groupName,
      tagSlug: null,
      activePct:
        knownSpanMs > 0
          ? Math.round((anyActiveDurationMs / denomMs) * 1000) / 10
          : 0,
      nonePct:
        knownSpanMs > 0
          ? Math.round((noneDurationMs / denomMs) * 1000) / 10
          : 0,
      hasOverlap: trackHasOverlap,
      members,
      beats,
    })
  }

  // Standalone tags (no dot prefix)
  for (const slug of standaloneSlugs) {
    const meta = resolveBeatTag(slug)
    let activeDurationMs = 0
    for (let i = 0; i < windowedStates.length; i++) {
      const pt = windowedStates[i]!
      const nextTs =
        i + 1 < windowedStates.length
          ? windowedStates[i + 1]!.ts
          : effectiveNowEndMs
      if (pt.tags.has(slug)) {
        activeDurationMs += Math.max(0, nextTs - pt.ts)
      }
    }

    const beats: Array<UptimeBeat> = []
    for (let i = 0; i < beatCount; i++) {
      const startMs = Math.round(rangeStartMs + i * slotMs)
      const endMs = Math.round(rangeStartMs + (i + 1) * slotMs)
      let active = false
      const isRecorded = startMs <= effectiveNowEndMs && endMs > knownStartMs
      if (isRecorded) {
        const sampleMs = Math.max(
          knownStartMs,
          Math.min(effectiveNowEndMs, startMs + slotMs * 0.5),
        )
        active = stateAt(sampleMs).tags.has(slug)
        if (!active) {
          for (const pt of timelineInWindow) {
            if (
              pt.ts >= startMs &&
              pt.ts <= Math.min(endMs, effectiveNowEndMs) &&
              pt.tags.has(slug)
            ) {
              active = true
              break
            }
          }
        }
      }
      beats.push({
        id: `tag-${slug}-${i}`,
        startMs,
        endMs,
        active,
        activeTags: active ? [meta] : [],
        hasSimultaneous: false,
        label: !isRecorded
          ? 'No record'
          : active
            ? `${meta.name} (active)`
            : `${meta.name} (absent)`,
        isRecorded,
      })
    }

    const denomMs = Math.max(1, knownSpanMs)
    const activePct =
      knownSpanMs > 0
        ? Math.round((activeDurationMs / denomMs) * 1000) / 10
        : 0

    tagTracks.push({
      id: `tag-${slug}`,
      title: meta.name,
      kind: 'tag',
      group: null,
      tagSlug: slug,
      activePct,
      nonePct: Math.max(0, Math.round((100 - activePct) * 10) / 10),
      hasOverlap: false,
      members: [{ ...meta, durationMs: activeDurationMs, activePct }],
      beats,
    })
  }

  // --- 2. Numeric & Text Property Tracks ---
  const allKeys = new Set<string>(Object.keys(params.currentCustomFields))
  for (const k of Object.keys(stateAt(knownStartMs).fields)) allKeys.add(k)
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

    // Classify numeric vs text across full history so type doesn't flip across windows
    let sawNonNumeric = false
    let sawNumeric = false
    for (const pt of timeline) {
      const val = pt.fields[key]
      if (val === undefined) continue
      if (typeof val === 'number' && Number.isFinite(val)) sawNumeric = true
      else sawNonNumeric = true
    }

    const numericPoints: Array<NumericPoint> = []
    for (const pt of windowedStates) {
      const val = pt.fields[key]
      if (typeof val === 'number' && Number.isFinite(val)) {
        const last = numericPoints[numericPoints.length - 1]
        if (!last || last.ts !== pt.ts) {
          numericPoints.push({ ts: pt.ts, value: val })
        }
      }
    }

    const isNumericTrack =
      (def?.fieldType === 'number' || (sawNumeric && !sawNonNumeric)) &&
      numericPoints.length > 0

    if (isNumericTrack) {
      // Carry the active value to the right edge of the window (up to now)
      const endStateVal = stateAt(effectiveNowEndMs).fields[key]
      if (
        typeof endStateVal === 'number' &&
        Number.isFinite(endStateVal) &&
        numericPoints[numericPoints.length - 1]!.ts < effectiveNowEndMs
      ) {
        numericPoints.push({ ts: effectiveNowEndMs, value: endStateVal })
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

    // Build contiguous Home Assistant-style horizontal state segments clipped to [rangeStartMs, rangeEndMs]
    const rawSegments: Array<{
      value: string
      startMs: number
      endMs: number
    }> = []

    for (let i = 0; i < windowedStates.length; i++) {
      const pt = windowedStates[i]!
      const nextTs =
        i + 1 < windowedStates.length
          ? windowedStates[i + 1]!.ts
          : effectiveNowEndMs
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

    // Skip keys that were always "(unset)" in this window
    if (
      rawSegments.length === 0 ||
      rawSegments.every((s) => s.value === UNSET)
    ) {
      continue
    }
    if (knownStartMs > rangeStartMs) {
      rawSegments.unshift({ value: NO_RECORD, startMs: rangeStartMs, endMs: knownStartMs })
    }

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
      latest: segments[segments.length - 1]?.value ?? UNSET,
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
