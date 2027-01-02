import type { CustomFieldsMap, CustomFieldsPatch } from './schema'

export const CUSTOM_FIELD_KEY_RE = /^[a-z0-9_]+(\.[a-z0-9_]+)*$/

export function isValidCustomFieldKey(key: string): boolean {
  return CUSTOM_FIELD_KEY_RE.test(key)
}

/** Merge a custom-field patch into a current map; `null` deletes a key. */
export function mergeCustomFields(
  current: CustomFieldsMap,
  patch: CustomFieldsPatch,
): CustomFieldsMap {
  const merged: Record<string, string | number | boolean> = { ...current }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete merged[k]
    } else {
      merged[k] = v
    }
  }
  return merged
}

/** Suggest a valid custom field key (preserving dots for prefix grouping) from a human label. */
export function suggestCustomFieldKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/_+/g, '_')
    .replace(/\._+|_+\./g, '.')
    .replace(/^[_.]+|[_.]+$/g, '')
}

export interface ParsedFieldKey {
  readonly fullKey: string
  /** Dot-separated prefix before the last dot, or null when ungrouped. */
  readonly group: string | null
  /** Top-level namespace segment (before the first dot), or null when ungrouped. */
  readonly rootGroup: string | null
  /** Leaf segment after the last dot (or fullKey if no dots). */
  readonly leaf: string
}

export function parseFieldKey(key: string): ParsedFieldKey {
  const lastDot = key.lastIndexOf('.')
  if (lastDot === -1) {
    return {
      fullKey: key,
      group: null,
      rootGroup: null,
      leaf: key,
    }
  }
  const firstDot = key.indexOf('.')
  return {
    fullKey: key,
    group: key.slice(0, lastDot),
    rootGroup: key.slice(0, firstDot),
    leaf: key.slice(lastDot + 1),
  }
}

export interface FieldPrefixGroup<T> {
  /** Group prefix (e.g. "probe.http", "probe.icmp", "net"), or null for top-level ungrouped fields. */
  readonly group: string | null
  /** Human-friendly label for rendering ("General" when ungrouped). */
  readonly title: string
  readonly items: ReadonlyArray<T>
}

/**
 * Group custom fields by their dot-separated prefix (e.g. `probe.http.url` -> group `probe.http`).
 * Ungrouped keys (no dots) come first under "General", followed by prefix groups sorted alphabetically.
 */
export function groupFieldsByPrefix<T extends { readonly key: string }>(
  items: ReadonlyArray<T>,
): ReadonlyArray<FieldPrefixGroup<T>> {
  const buckets = new Map<string, Array<T>>()
  for (const item of items) {
    const { group } = parseFieldKey(item.key)
    const bucketKey = group ?? ''
    const list = buckets.get(bucketKey) ?? []
    list.push(item)
    buckets.set(bucketKey, list)
  }

  return Array.from(buckets.entries())
    .sort(([a], [b]) => {
      if (a === '' && b !== '') return -1
      if (b === '' && a !== '') return 1
      return a.localeCompare(b)
    })
    .map(([bucketKey, list]) => ({
      group: bucketKey === '' ? null : bucketKey,
      title: bucketKey === '' ? 'General' : bucketKey,
      items: list.slice().sort((a, b) => a.key.localeCompare(b.key)),
    }))
}
