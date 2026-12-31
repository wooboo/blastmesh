import type { MeshSnapshot } from '@/server/service'
import { STATUS_TAG_DOWN, STATUS_TAG_UP } from './alerts'
import { JOB_FAILING_TAG } from './jobs'
import { parseMultiFilter, type ComponentItem, type MeshSearch, type TagItem } from './schema'

/** Dependency tag of the edge from a host to what runs on it. */
export const HOSTS_TAG = 'hosts'
const STATUS_TAG_DEGRADED = 'probe.status.degraded'
/** Shown as health, so they are not offered a second time as tags. */
const HEALTH_TAGS: ReadonlyArray<string> = [
  STATUS_TAG_UP,
  STATUS_TAG_DEGRADED,
  STATUS_TAG_DOWN,
  JOB_FAILING_TAG,
]

/** The most urgent first. */
export const MESH_HEALTHS = ['down', 'attention', 'unknown', 'ok'] as const
export type MeshHealth = (typeof MESH_HEALTHS)[number]
export const HEALTH_LABELS: Readonly<Record<MeshHealth, string>> = {
  down: 'Down',
  attention: 'Needs attention',
  unknown: 'Not probed',
  ok: 'Healthy',
}
export const HEALTH_COLORS: Readonly<Record<MeshHealth, string>> = {
  down: '#ef4444',
  attention: '#f59e0b',
  unknown: '#71717a',
  ok: '#22c55e',
}

export interface MeshItem {
  readonly component: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
  readonly health: MeshHealth
  readonly hosts: ReadonlyArray<ComponentItem>
  /** IDs of direct neighbours: what it needs, and what needs it. */
  readonly upstream: ReadonlyArray<string>
  readonly downstream: ReadonlyArray<string>
  /** How many components depend on it at any distance. */
  readonly dependents: number
}

export interface MeshIndex {
  /** Most urgent first. */
  readonly items: ReadonlyArray<MeshItem>
  readonly byId: ReadonlyMap<string, MeshItem>
  readonly bySlug: ReadonlyMap<string, MeshItem>
}

export type MeshIndexSource = Pick<
  MeshSnapshot,
  'components' | 'dependencies' | 'tags' | 'computedTags' | 'tagScheduleEval' | 'propagation'
>

export function compareUrgency(a: MeshItem, b: MeshItem): number {
  return (
    MESH_HEALTHS.indexOf(a.health) - MESH_HEALTHS.indexOf(b.health) ||
    b.dependents - a.dependents ||
    a.component.name.localeCompare(b.component.name)
  )
}

export function buildMeshIndex(source: MeshIndexSource): MeshIndex {
  const tagById = new Map(source.tags.map((t) => [t.id, t]))
  const componentById = new Map(source.components.map((c) => [c.id, c]))
  const hostsTagId = source.tags.find(
    (t) => t.scope === 'dependency' && t.slug === HOSTS_TAG,
  )?.id
  const sets = () => new Map(source.components.map((c) => [c.id, new Set<string>()]))
  const upstream = sets()
  const downstream = sets()
  const hosts = sets()
  for (const d of source.dependencies) {
    if (!componentById.has(d.sourceId) || !componentById.has(d.targetId)) continue
    upstream.get(d.targetId)!.add(d.sourceId)
    downstream.get(d.sourceId)!.add(d.targetId)
    if (hostsTagId && d.tagIds.includes(hostsTagId)) hosts.get(d.targetId)!.add(d.sourceId)
  }

  function countDependents(id: string): number {
    const seen = new Set([id])
    // A Set visits entries that are added while it is being iterated.
    for (const current of seen) {
      for (const next of downstream.get(current)!) seen.add(next)
    }
    return seen.size - 1
  }

  function healthOf(id: string, tags: ReadonlyArray<TagItem>): MeshHealth {
    const has = (slug: string) => tags.some((t) => t.slug === slug)
    const impact = source.propagation.components[id]
    if (
      has(STATUS_TAG_DOWN) ||
      impact?.directEvents.some((e) => e.kind === 'outage' && e.status === 'active')
    ) {
      return 'down'
    }
    if (has(STATUS_TAG_DEGRADED) || has(JOB_FAILING_TAG) || impact?.hasActiveOutageImpact) {
      return 'attention'
    }
    return has(STATUS_TAG_UP) ? 'ok' : 'unknown'
  }

  const items = source.components
    .map((component): MeshItem => {
      const { id } = component
      const tagIds = new Set([
        ...component.tagIds,
        ...(source.computedTags.nodeTagIdsByComponent[id] ?? []),
        ...(source.tagScheduleEval.activeTagIdsByComponent[id] ?? []),
      ])
      const tags = [...tagIds].flatMap((t) => tagById.get(t) ?? [])
      return {
        component,
        tags,
        health: healthOf(id, tags),
        hosts: [...hosts.get(id)!].map((h) => componentById.get(h)!),
        upstream: [...upstream.get(id)!],
        downstream: [...downstream.get(id)!],
        dependents: countDependents(id),
      }
    })
    .sort(compareUrgency)
  return {
    items,
    byId: new Map(items.map((i) => [i.component.id, i])),
    bySlug: new Map(items.map((i) => [i.component.slug, i])),
  }
}

export interface SearchHit {
  readonly item: MeshItem
  /** What matched, when it was not the name. */
  readonly reason: string | null
}

function matchWord(item: MeshItem, word: string): { score: number; reason: string | null } | null {
  const { component } = item
  const name = component.name.toLowerCase()
  const includes = (text: string) => text.toLowerCase().includes(word)
  if (name.startsWith(word)) return { score: 6, reason: null }
  if (name.split(/[^\p{L}\p{N}]+/u).some((part) => part.startsWith(word))) {
    return { score: 5, reason: null }
  }
  if (name.includes(word) || component.slug.includes(word)) return { score: 4, reason: null }
  const tag = item.tags.find((t) => includes(t.name) || includes(t.slug))
  if (tag) return { score: 3, reason: tag.name }
  if (includes(component.team)) return { score: 3, reason: component.team }
  const host = item.hosts.find((h) => includes(h.name))
  if (host) return { score: 2, reason: `on ${host.name}` }
  const field = Object.entries(component.customFields).find(
    // Probe and job bookkeeping would match dates and the word "ok" everywhere.
    ([key, value]) => !/^(checkin|probe\.result)\./.test(key) && includes(String(value)),
  )
  if (field) return { score: 2, reason: String(field[1]) }
  if (includes(component.description)) return { score: 1, reason: component.description }
  return null
}

/** Every word has to match. The best match comes first, then the most urgent. */
export function searchMesh(items: ReadonlyArray<MeshItem>, query: string): Array<SearchHit> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items
    .flatMap((item) => {
      const matches = words.map((word) => matchWord(item, word))
      if (matches.includes(null)) return []
      return {
        item,
        reason: matches.find((m) => m?.reason)?.reason ?? null,
        score: matches.reduce((sum, m) => sum + m!.score, 0),
      }
    })
    .sort((a, b) => b.score - a.score)
    .map(({ item, reason }) => ({ item, reason }))
}

export const FACET_KEYS = ['health', 'nodeTag', 'host', 'team'] as const
export type FacetKey = (typeof FACET_KEYS)[number]
export type MeshFacetFilters = Pick<MeshSearch, FacetKey>
export const FACET_LABELS: Readonly<Record<FacetKey, string>> = {
  health: 'Health',
  nodeTag: 'Tag',
  host: 'Runs on',
  team: 'Team',
}

function facetValues(item: MeshItem, key: FacetKey): ReadonlyArray<string> {
  switch (key) {
    case 'health':
      return [item.health]
    case 'nodeTag':
      return item.tags.map((t) => t.slug)
    case 'host':
      return item.hosts.map((h) => h.slug)
    case 'team':
      return [item.component.team]
  }
}

/** Any value within one facet, all facets together. */
export function filterMesh(
  items: ReadonlyArray<MeshItem>,
  filters: MeshFacetFilters,
): ReadonlyArray<MeshItem> {
  const active = FACET_KEYS.map((key) => ({ key, values: parseMultiFilter(filters[key]) })).filter(
    (f) => f.values.length > 0,
  )
  if (active.length === 0) return items
  return items.filter((item) =>
    active.every(({ key, values }) => facetValues(item, key).some((v) => values.includes(v))),
  )
}

export interface FacetOption {
  readonly key: FacetKey
  readonly value: string
  readonly label: string
  readonly color: string | null
  /** Components it would show together with the other facets. */
  readonly count: number
  readonly selected: boolean
}

export function listFacetOptions(
  index: MeshIndex,
  tags: ReadonlyArray<TagItem>,
  filters: MeshFacetFilters,
  key: FacetKey,
): Array<FacetOption> {
  const selected = parseMultiFilter(filters[key])
  const others = filterMesh(index.items, { ...filters, [key]: 'all' })
  const count = (items: ReadonlyArray<MeshItem>, value: string) =>
    items.filter((i) => facetValues(i, key).includes(value)).length
  const option = (value: string, label: string, color: string | null): FacetOption => ({
    key,
    value,
    label,
    color,
    count: count(others, value),
    selected: selected.includes(value),
  })
  const used = new Set(index.items.flatMap((i) => facetValues(i, key)))
  const isListed = (value: string) => used.has(value) || selected.includes(value)
  const byLabel = (a: FacetOption, b: FacetOption) => a.label.localeCompare(b.label)

  switch (key) {
    case 'health':
      return MESH_HEALTHS.filter(isListed).map((h) =>
        option(h, HEALTH_LABELS[h], HEALTH_COLORS[h]),
      )
    case 'nodeTag':
      return tags
        .filter(
          (t) =>
            t.scope === 'node' &&
            isListed(t.slug) &&
            (!HEALTH_TAGS.includes(t.slug) || selected.includes(t.slug)),
        )
        .map((t) => option(t.slug, t.name, t.color))
        .sort(byLabel)
    case 'host':
      return [...new Set([...used, ...selected])]
        .map((slug) => option(slug, index.bySlug.get(slug)?.component.name ?? slug, null))
        .sort(byLabel)
    case 'team':
      return [...new Set([...used, ...selected])].map((t) => option(t, t, null)).sort(byLabel)
  }
}

/** Neighbours by distance: `[0]` is one step away. Each component appears once, at its shortest distance. */
export function neighbourLevels(
  index: MeshIndex,
  item: MeshItem,
  direction: 'upstream' | 'downstream',
  maxSteps: number,
): Array<Array<MeshItem>> {
  const seen = new Set([item.component.id])
  const levels: Array<Array<MeshItem>> = []
  let frontier: ReadonlyArray<MeshItem> = [item]
  while (levels.length < maxSteps) {
    const next: Array<MeshItem> = []
    for (const id of frontier.flatMap((i) => i[direction])) {
      if (seen.has(id)) continue
      seen.add(id)
      next.push(index.byId.get(id)!)
    }
    if (next.length === 0) break
    levels.push(next.sort(compareUrgency))
    frontier = next
  }
  return levels
}
