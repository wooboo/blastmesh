import type { CustomFieldsMap, FieldChange } from './schema'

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

export function isLatencyKey(key: string): boolean {
  return key === 'probe_latency_ms' || key.endsWith('.latency_ms')
}

/** A value of every single check. It is kept as a measurement, not as a change. */
export function isMeasurementKey(key: string): boolean {
  return isCheckedAtKey(key) || isLatencyKey(key)
}

export function withoutMeasurements(
  changes: ReadonlyArray<FieldChange>,
): ReadonlyArray<FieldChange> {
  return changes.filter((ch) => !isMeasurementKey(ch.key))
}

/** More of them for one page would take the server and the browser too long. */
export const MAX_LISTED_CHANGES = 20_000

/** The newest entries that fit, and since when they are complete. Takes them oldest first. */
export function limitChanges<T extends { readonly createdAt: string }>(
  entries: ReadonlyArray<T>,
): { readonly entries: ReadonlyArray<T>; readonly completeFromMs: number | null } {
  if (entries.length <= MAX_LISTED_CHANGES) return { entries, completeFromMs: null }
  const kept = entries.slice(-MAX_LISTED_CHANGES)
  return { entries: kept, completeFromMs: Date.parse(kept[0]!.createdAt) }
}

/** Stops a component that keeps changing from filling the disk before its changes expire. */
export const MAX_CHANGES_PER_COMPONENT = 20_000
