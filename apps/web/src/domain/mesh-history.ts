import { parseFieldKey } from './field-groups'
import { isCheckedAtKey, isMeasurementKey } from './history'
import {
  buildNodeHistoryVisuals,
  NO_RECORD,
  UNSET,
  type NumericPoint,
  type StateSegment,
  type TagHistoryTrack,
} from './history-timeline'
import type {
  ComponentHistoryEntry,
  ComponentItem,
  CustomFieldDef,
  CustomFieldsMap,
  TagItem,
} from './schema'

/** Time and value; null where nothing was measured. */
export type SeriesPoint = readonly [number, number | null]

export interface ComponentPast {
  readonly slug: string
  /** What the component has now. */
  readonly tags: ReadonlyArray<string>
  readonly fields: CustomFieldsMap
  /** Oldest first, without measurements. */
  readonly entries: ReadonlyArray<ComponentHistoryEntry>
  /** Nothing is known about the time before. */
  readonly recordedFromMs: number | null
  readonly series: Readonly<Record<string, ReadonlyArray<SeriesPoint>>>
}

export interface MeshHistory {
  readonly nowMs: number
  readonly startMs: number
  readonly endMs: number
  readonly components: ReadonlyArray<ComponentPast>
}

function groupBy<T>(items: ReadonlyArray<T>, keyOf: (item: T) => string): Map<string, Array<T>> {
  const groups = new Map<string, Array<T>>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

const SERIES_POINTS = 120
/** Probes report every few minutes at most; after such a break the value is not carried on. */
const MAX_SAMPLE_GAP_MS = 60 * 60_000

function buildSeries(
  key: string,
  current: unknown,
  entries: ReadonlyArray<ComponentHistoryEntry>,
  startMs: number,
  endMs: number,
): ReadonlyArray<SeriesPoint> {
  const samples = entries.filter((e) => e.fieldChanges.some((ch) => isMeasurementKey(ch.key)))
  const changeIn = (e: ComponentHistoryEntry) => e.fieldChanges.find((ch) => ch.key === key)
  const first = samples.find(changeIn)
  const asNumber = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  let value = asNumber(first ? changeIn(first)!.before : current)

  const slotMs = Math.max(1, (endMs - startMs) / SERIES_POINTS)
  const points: Array<[number, number | null]> = []
  let slot = -1
  for (const sample of samples) {
    const change = changeIn(sample)
    if (change) value = asNumber(change.after)
    const ts = Date.parse(sample.createdAt)
    if (ts > endMs) break
    const last = points.at(-1)
    if (last && ts - last[0] > MAX_SAMPLE_GAP_MS) points.push([last[0] + 1, null])
    const nextSlot = Math.floor((ts - startMs) / slotMs)
    // The highest value of a slot stands for it, so that short peaks stay visible.
    if (last && nextSlot === slot) {
      if (value !== null && (last[1] === null || value > last[1])) last[1] = value
    } else {
      points.push([ts, value])
    }
    slot = nextSlot
  }
  return points.some(([, v]) => v !== null) ? points : []
}

/** Server side: the entries are many, but nearly all of them are measurements. */
export function buildMeshHistory(params: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly tags: ReadonlyArray<TagItem>
  /** Oldest first, from the start up to now. */
  readonly entries: ReadonlyArray<ComponentHistoryEntry>
  readonly recordedFrom: ReadonlyMap<string, string>
  readonly startMs: number | null
  readonly endMs: number | null
  readonly measurements: ReadonlyArray<string>
  readonly nowMs: number
}): MeshHistory {
  const { nowMs } = params
  const oldest = [...params.recordedFrom.values()].map((iso) => Date.parse(iso))
  const startMs = params.startMs ?? oldest.reduce((a, b) => Math.min(a, b), nowMs - 60_000)
  const endMs = Math.max(startMs + 1_000, params.endMs ?? nowMs)
  const slugByTagId = new Map(params.tags.map((t) => [t.id, t.slug]))
  const entriesOf = groupBy(params.entries, (e) => e.componentId)
  const measurements = params.measurements.filter(isMeasurementKey)

  return {
    nowMs,
    startMs,
    endMs,
    components: params.components.map((c) => {
      const entries = entriesOf.get(c.id) ?? []
      const from = params.recordedFrom.get(c.id)
      return {
        slug: c.slug,
        tags: c.tagIds.flatMap((id) => slugByTagId.get(id) ?? []),
        fields: Object.fromEntries(
          Object.entries(c.customFields).filter(([key]) => !isCheckedAtKey(key)),
        ),
        entries: entries.flatMap((e) => {
          const fieldChanges = e.fieldChanges.filter((ch) => !isMeasurementKey(ch.key))
          const isEmpty =
            fieldChanges.length + e.tagsAdded.length + e.tagsRemoved.length === 0
          return isEmpty && e.kind !== 'created' ? [] : [{ ...e, fieldChanges }]
        }),
        recordedFromMs: from === undefined ? null : Date.parse(from),
        series: Object.fromEntries(
          measurements
            .filter((key) => key in c.customFields)
            .map((key) => [
              key,
              buildSeries(key, c.customFields[key], entries, startMs, endMs),
            ]),
        ),
      }
    }),
  }
}

export interface HistoryRow {
  readonly id: string
  readonly slug: string
  readonly name: string
  /** The tag, tag group or property. */
  readonly subject: string
  /** It had the tag, or a value of the property, at some point of the period. */
  readonly hadIt: boolean
  readonly changed: boolean
  readonly track:
    | { readonly kind: 'tags'; readonly tags: TagHistoryTrack }
    | { readonly kind: 'state'; readonly key: string; readonly segments: ReadonlyArray<StateSegment> }
    | {
        readonly kind: 'number'
        readonly points: ReadonlyArray<SeriesPoint>
        readonly min: number
        readonly max: number
        readonly latest: number | null
      }
}

export interface HistorySection {
  readonly key: string
  readonly title: string
  readonly rows: ReadonlyArray<HistoryRow>
}

export interface HistoryView {
  readonly sections: ReadonlyArray<HistorySection>
  /** Components without any row left. */
  readonly hidden: number
}

export const HISTORY_BEATS = 60

function numberTrack(points: ReadonlyArray<SeriesPoint>): HistoryRow['track'] {
  const values = points.flatMap(([, v]) => (v === null ? [] : [v]))
  return {
    kind: 'number',
    points,
    min: values.reduce((a, b) => Math.min(a, b), Infinity),
    max: values.reduce((a, b) => Math.max(a, b), -Infinity),
    latest: points.at(-1)?.[1] ?? null,
  }
}

/** Rows of the chosen tags and properties for the given components, on one time axis. */
export function buildHistoryView(params: {
  readonly history: MeshHistory
  /** In the order to show them. */
  readonly components: ReadonlyArray<Pick<ComponentItem, 'slug' | 'name'>>
  readonly tags: ReadonlyArray<TagItem>
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly tagSlugs: ReadonlyArray<string>
  readonly fieldKeys: ReadonlyArray<string>
  readonly groupBy: 'subject' | 'component'
  readonly hideAbsent: boolean
  readonly onlyChanged: boolean
}): HistoryView {
  const { history, fieldKeys } = params
  const { startMs, endMs, nowMs } = history
  const pastBySlug = new Map(history.components.map((c) => [c.slug, c]))
  const tagBySlug = new Map(
    params.tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
  )
  const fieldLabel = new Map(params.fieldDefs.map((f) => [f.key, f.label]))

  // Tags with one prefix, such as probe.status.up and .down, share a row.
  const tagGroups = groupBy(params.tagSlugs, (slug) => parseFieldKey(slug).group ?? slug)
  const subjects = [
    ...[...tagGroups].map(([key, slugs]) => ({
      key: `tag:${key}`,
      title: slugs.length === 1 ? (tagBySlug.get(slugs[0]!)?.name ?? slugs[0]!) : key,
      slugs,
      field: null,
    })),
    ...fieldKeys.map((key) => ({
      key: `field:${key}`,
      title: fieldLabel.get(key) ?? key,
      slugs: [],
      field: key,
    })),
  ]
  const chosenTags = new Set(params.tagSlugs)
  const chosenFields = new Set(fieldKeys)
  const isInPeriod = (e: ComponentHistoryEntry) => {
    const ts = Date.parse(e.createdAt)
    return ts > startMs && ts <= endMs
  }

  function rowsOf(component: Pick<ComponentItem, 'slug' | 'name'>): ReadonlyArray<HistoryRow> {
    const past = pastBySlug.get(component.slug)
    if (!past) return []
    const entries = past.entries.map((e) => ({
      ...e,
      tagsAdded: e.tagsAdded.filter((t) => chosenTags.has(t)),
      tagsRemoved: e.tagsRemoved.filter((t) => chosenTags.has(t)),
      fieldChanges: e.fieldChanges.filter((ch) => chosenFields.has(ch.key)),
    }))
    const visuals = buildNodeHistoryVisuals({
      entries,
      currentTagSlugs: past.tags.filter((t) => chosenTags.has(t)),
      currentCustomFields: Object.fromEntries(
        Object.entries(past.fields).filter(
          ([key]) => chosenFields.has(key) && !isMeasurementKey(key),
        ),
      ),
      fieldDefs: params.fieldDefs,
      tags: params.tags,
      nowMs,
      beatCount: HISTORY_BEATS,
      recordedFromMs: past.recordedFromMs,
      windowStartMs: startMs,
      windowEndMs: endMs,
    })
    const knownStartMs = Math.max(startMs, past.recordedFromMs ?? startMs)
    const changes = entries.filter((e) => e.kind !== 'created' && isInPeriod(e))

    return subjects.map((subject): HistoryRow => {
      const row = {
        id: `${component.slug}|${subject.key}`,
        slug: component.slug,
        name: component.name,
        subject: subject.title,
      }
      const { field } = subject
      if (field === null) {
        const groupKey = subject.key.slice('tag:'.length)
        const tags = visuals.tagTracks.find((t) => (t.group ?? t.tagSlug) === groupKey)
        return {
          ...row,
          hadIt: tags?.members.some((m) => m.durationMs > 0) ?? false,
          changed: changes.some((e) =>
            [...e.tagsAdded, ...e.tagsRemoved].some((t) => subject.slugs.includes(t)),
          ),
          track: { kind: 'tags', tags: tags ?? emptyTrack(subject, startMs, endMs, knownStartMs, nowMs) },
        }
      }
      const numeric = visuals.numericTracks.find((t) => t.key === field)
      if (isMeasurementKey(field) || numeric) {
        const track = numberTrack(
          numeric
            ? numeric.points.map((p: NumericPoint) => [p.ts, p.value] as const)
            : (past.series[field] ?? []),
        )
        const isKnown = track.kind === 'number' && track.points.length > 0
        return { ...row, hadIt: isKnown, changed: isKnown && track.min !== track.max, track }
      }
      const segments = visuals.textTracks.find((t) => t.key === field)?.segments ?? []
      return {
        ...row,
        hadIt: segments.some((s) => s.value !== UNSET && s.value !== NO_RECORD),
        changed: segments.filter((s) => s.value !== NO_RECORD).length > 1,
        track: { kind: 'state', key: field, segments },
      }
    })
  }

  const groups = params.components.map((component) => ({
    component,
    rows: rowsOf(component).filter(
      (r) => (!params.hideAbsent || r.hadIt) && (!params.onlyChanged || r.changed),
    ),
  }))
  const allRows = groups.flatMap((g) => g.rows)
  const sections =
    params.groupBy === 'component'
      ? groups.map((g) => ({
          key: g.component.slug,
          title: g.component.name,
          rows: g.rows,
        }))
      : subjects.map((s) => ({
          key: s.key,
          title: s.title,
          rows: allRows.filter((r) => r.id === `${r.slug}|${s.key}`),
        }))
  return {
    sections: sections.filter((s) => s.rows.length > 0),
    hidden: groups.filter((g) => g.rows.length === 0).length,
  }
}

function emptyTrack(
  subject: { readonly key: string; readonly title: string },
  startMs: number,
  endMs: number,
  knownStartMs: number,
  nowMs: number,
): TagHistoryTrack {
  const slotMs = (endMs - startMs) / HISTORY_BEATS
  return {
    id: subject.key,
    title: subject.title,
    kind: 'tag',
    group: null,
    tagSlug: null,
    activePct: 0,
    nonePct: 100,
    hasOverlap: false,
    members: [],
    beats: Array.from({ length: HISTORY_BEATS }, (_, i) => {
      const from = Math.round(startMs + i * slotMs)
      const to = Math.round(startMs + (i + 1) * slotMs)
      const isRecorded = from <= nowMs && to > knownStartMs
      return {
        id: `${subject.key}-${i}`,
        startMs: from,
        endMs: to,
        active: false,
        activeTags: [],
        hasSimultaneous: false,
        label: isRecorded ? 'Without it' : 'No record',
        isRecorded,
      }
    }),
  }
}

export interface HistorySubjectOption {
  readonly value: string
  readonly label: string
  readonly color: string | null
}

/** Tags and properties that any component has now or had in the period. */
export function listHistorySubjects(
  history: MeshHistory,
  tags: ReadonlyArray<TagItem>,
  fieldDefs: ReadonlyArray<CustomFieldDef>,
): {
  readonly tags: ReadonlyArray<HistorySubjectOption>
  readonly fields: ReadonlyArray<HistorySubjectOption>
} {
  const slugs = new Set<string>()
  const keys = new Set<string>()
  for (const c of history.components) {
    for (const slug of c.tags) slugs.add(slug)
    for (const key of Object.keys(c.fields)) keys.add(key)
    for (const e of c.entries) {
      for (const slug of [...e.tagsAdded, ...e.tagsRemoved]) slugs.add(slug)
      for (const ch of e.fieldChanges) keys.add(ch.key)
    }
  }
  const tagBySlug = new Map(tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]))
  const label = new Map(fieldDefs.map((f) => [f.key, f.label]))
  const isProblem = (slug: string) => (tagBySlug.get(slug)?.alertLevel ?? null) !== null
  return {
    tags: [...slugs]
      .map((slug) => ({
        value: slug,
        label: tagBySlug.get(slug)?.name ?? slug,
        color: tagBySlug.get(slug)?.color ?? null,
      }))
      // Problems first, as in the filters of the map.
      .sort(
        (a, b) =>
          Number(isProblem(b.value)) - Number(isProblem(a.value)) ||
          a.label.localeCompare(b.label),
      ),
    fields: [...keys]
      .filter((key) => !isCheckedAtKey(key))
      .sort()
      .map((key) => ({
        value: key,
        label: label.has(key) && label.get(key) !== key ? `${label.get(key)} (${key})` : key,
        color: null,
      })),
  }
}
