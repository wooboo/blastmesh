import type { ComponentHistoryEntry, CustomFieldsMap, FieldChange } from './schema'

export function diffTagSlugs(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): {
  readonly added: ReadonlyArray<string>
  readonly removed: ReadonlyArray<string>
} {
  const beforeSet = new Set(before)
  const afterSet = new Set(after)

  const added = Array.from(afterSet)
    .filter((s) => !beforeSet.has(s))
    .sort()
  const removed = Array.from(beforeSet)
    .filter((s) => !afterSet.has(s))
    .sort()

  return { added, removed }
}

export function diffCustomFields(
  before: CustomFieldsMap,
  after: CustomFieldsMap,
): ReadonlyArray<FieldChange> {
  const keys = Array.from(
    new Set([...Object.keys(before), ...Object.keys(after)]),
  ).sort()

  const changes: Array<FieldChange> = []
  for (const key of keys) {
    const prev = before[key] ?? null
    const next = after[key] ?? null
    if (prev !== next) {
      changes.push({ key, before: prev, after: next })
    }
  }
  return changes
}

/** Time of the last check: it changes with every check and says nothing else. */
export function isCheckedAtKey(key: string): boolean {
  return (
    key === 'probe_checked_at' ||
    /^checkin\.([a-z0-9_]+\.)?last_at$/.test(key) ||
    key.endsWith('.checked_at')
  )
}

function isLatencyKey(key: string): boolean {
  return key === 'probe_latency_ms' || key.endsWith('.latency_ms')
}

/** A value measured again and again, which would crowd every other change out of the history. */
export function isMeasurementKey(key: string): boolean {
  return isCheckedAtKey(key) || isLatencyKey(key)
}

/** An entry with measurements only. */
export function isSample(
  entry: Pick<ComponentHistoryEntry, 'kind' | 'tagsAdded' | 'tagsRemoved' | 'fieldChanges'>,
): boolean {
  return (
    entry.kind !== 'created' &&
    entry.tagsAdded.length === 0 &&
    entry.tagsRemoved.length === 0 &&
    entry.fieldChanges.every((ch) => isMeasurementKey(ch.key))
  )
}

/** Samples are kept while they are among this many newest entries of a component. */
export const KEPT_SAMPLES = 500
/** Everything else is kept much longer. */
export const KEPT_ENTRIES = 3000

/**
 * Decide whether a probe update is meaningful enough to record in component history:
 * - Always record tag transitions (`probe-up` <-> `probe-down` <-> `probe-degraded`).
 * - Always record changes to non-heartbeat fields (error, http_status, kind, endpoint, etc.).
 * - Always record significant latency shifts (>= 25ms AND >= 20% delta).
 * - Record periodic heartbeat samples if >= 15 minutes passed since last recorded entry.
 */
export function shouldRecordProbeHistory(params: {
  readonly tagChanged: boolean
  readonly fieldChanges: ReadonlyArray<FieldChange>
  readonly lastRecordedAtIso: string | null
  readonly nowIso?: string
}): boolean {
  if (params.tagChanged) return true
  if (params.fieldChanges.length === 0) return false

  for (const ch of params.fieldChanges) {
    if (isCheckedAtKey(ch.key)) continue
    if (isLatencyKey(ch.key)) {
      if (typeof ch.before !== 'number' || typeof ch.after !== 'number') {
        return true
      }
      const delta = Math.abs(ch.after - ch.before)
      const base = Math.max(1, ch.before)
      if (delta >= 10 && delta / base >= 0.15) {
        return true
      }
      continue
    }
    // Any other property change (error, http_status, kind, config) is always meaningful
    return true
  }

  // Only checked_at / minor latency jitter changed — record a heartbeat every 2m
  // so Uptime Kuma bars and numeric charts stay smooth without spamming every 30s tick
  if (!params.lastRecordedAtIso) return true
  const prevMs = Date.parse(params.lastRecordedAtIso)
  const nowMs = params.nowIso ? Date.parse(params.nowIso) : Date.now()
  if (Number.isNaN(prevMs)) return true
  return nowMs - prevMs >= 2 * 60 * 1000
}
