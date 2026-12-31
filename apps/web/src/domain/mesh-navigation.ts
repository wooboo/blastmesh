import type { MeshSnapshot } from '@/server/service'
import {
  listProblems,
  STATUS_TAG_DEGRADED,
  STATUS_TAG_DOWN,
  STATUS_TAG_UP,
  type ComponentProblem,
} from './alert-tags'
import {
  parseMultiFilter,
  type ComponentItem,
  type DependencyItem,
  type MeshSearch,
  type TagItem,
} from './schema'

/** Dependency tag of the edge from a host to what runs on it. */
export const HOSTS_TAG = 'hosts'
/** Shown as health, so they are not offered a second time as tags. */
const HEALTH_TAGS: ReadonlyArray<string> = [
  STATUS_TAG_UP,
  STATUS_TAG_DEGRADED,
  STATUS_TAG_DOWN,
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

export interface MeshRelation {
  readonly dependency: DependencyItem
  /** Assigned and computed tags. */
  readonly tags: ReadonlyArray<TagItem>
}

export interface MeshItem {
  readonly component: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
  readonly health: MeshHealth
  /** Its tags with an alert level, the most serious first. */
  readonly problems: ReadonlyArray<ComponentProblem>
  readonly hosts: ReadonlyArray<ComponentItem>
  /** IDs of direct neighbours: what it needs, and what needs it. */
  readonly upstream: ReadonlyArray<string>
  readonly downstream: ReadonlyArray<string>
  /** The dependencies behind `upstream` and `downstream`. */
  readonly incoming: ReadonlyArray<MeshRelation>
  readonly outgoing: ReadonlyArray<MeshRelation>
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
  const relationLists = () =>
    new Map(source.components.map((c) => [c.id, new Array<MeshRelation>()]))
  const incoming = relationLists()
  const outgoing = relationLists()
  for (const d of source.dependencies) {
    if (!componentById.has(d.sourceId) || !componentById.has(d.targetId)) continue
    upstream.get(d.targetId)!.add(d.sourceId)
    downstream.get(d.sourceId)!.add(d.targetId)
    const relationTagIds = new Set([
      ...d.tagIds,
      ...(source.computedTags.depTagIdsByDependency[d.id] ?? []),
    ])
    const relation: MeshRelation = {
      dependency: d,
      tags: [...relationTagIds].flatMap((t) => tagById.get(t) ?? []),
    }
    incoming.get(d.targetId)!.push(relation)
    outgoing.get(d.sourceId)!.push(relation)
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

  function healthOf(id: string, tags: ReadonlyArray<TagItem>, hasProblems: boolean): MeshHealth {
    const has = (slug: string) => tags.some((t) => t.slug === slug)
    const impact = source.propagation.components[id]
    if (
      has(STATUS_TAG_DOWN) ||
      impact?.directEvents.some((e) => e.kind === 'outage' && e.status === 'active')
    ) {
      return 'down'
    }
    if (has(STATUS_TAG_DEGRADED) || hasProblems || impact?.hasActiveOutageImpact) {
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
      const problems = listProblems(component, tags)
      return {
        component,
        tags,
        health: healthOf(id, tags, problems.length > 0),
        problems,
        hosts: [...hosts.get(id)!].map((h) => componentById.get(h)!),
        upstream: [...upstream.get(id)!],
        downstream: [...downstream.get(id)!],
        incoming: incoming.get(id)!,
        outgoing: outgoing.get(id)!,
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
        // Problems first, then the rest by name.
        .sort(
          (a, b) =>
            Number(b.alertLevel !== null) - Number(a.alertLevel !== null) ||
            a.name.localeCompare(b.name),
        )
        .map((t) => option(t.slug, t.name, t.color))
    case 'host':
      return [...new Set([...used, ...selected])]
        .map((slug) => option(slug, index.bySlug.get(slug)?.component.name ?? slug, null))
        .sort(byLabel)
    case 'team':
      return [...new Set([...used, ...selected])].map((t) => option(t, t, null)).sort(byLabel)
  }
}

/** A component at its place in the neighbourhood: 0 is the centre, -1 one step above it, 2 two steps below. */
export interface NeighbourCard {
  readonly item: MeshItem
  readonly level: number
}

/** Everything `to` needs from `from`. */
export interface NeighbourLink {
  readonly from: NeighbourCard
  readonly to: NeighbourCard
  readonly relations: ReadonlyArray<MeshRelation>
  /** Does not match the filter; kept to show how a match is connected to the centre. */
  readonly isContext?: boolean
  /** The tags that match the filter. */
  readonly matchingTags?: ReadonlyArray<TagItem>
}

export interface Neighbourhood {
  /** From the top: the furthest thing it needs first, the centre, then what needs it. */
  readonly levels: ReadonlyArray<ReadonlyArray<NeighbourCard>>
  /** Every relation between the components in it, not only those that lead to the centre. */
  readonly links: ReadonlyArray<NeighbourLink>
}

/**
 * What the component needs and what needs it, up to `maxSteps` away. In each direction a
 * component appears once, at its shortest distance; in a loop it can appear on both sides.
 */
export function buildNeighbourhood(
  index: MeshIndex,
  centre: MeshItem,
  maxSteps: number,
): Neighbourhood {
  function walk(sign: -1 | 1): Array<Array<NeighbourCard>> {
    const seen = new Set([centre.component.id])
    const levels: Array<Array<NeighbourCard>> = []
    let frontier: ReadonlyArray<MeshItem> = [centre]
    while (levels.length < maxSteps) {
      const next: Array<MeshItem> = []
      for (const id of frontier.flatMap((i) => (sign < 0 ? i.upstream : i.downstream))) {
        if (seen.has(id)) continue
        seen.add(id)
        next.push(index.byId.get(id)!)
      }
      if (next.length === 0) break
      const level = sign * (levels.length + 1)
      levels.push(next.sort(compareUrgency).map((item) => ({ item, level })))
      frontier = next
    }
    return levels
  }

  const levels = [
    ...walk(-1).reverse(),
    [{ item: centre, level: 0 }],
    ...walk(1),
  ]

  const cardsById = new Map<string, Array<NeighbourCard>>()
  for (const card of levels.flat()) {
    const { id } = card.item.component
    cardsById.set(id, [...(cardsById.get(id) ?? []), card])
  }
  const relationsByPair = new Map<string, Array<MeshRelation>>()
  for (const { item } of new Map(levels.flat().map((c) => [c.item, c])).values()) {
    for (const relation of item.outgoing) {
      const { sourceId, targetId } = relation.dependency
      const key = `${sourceId}:${targetId}`
      relationsByPair.set(key, [...(relationsByPair.get(key) ?? []), relation])
    }
  }
  const links = [...relationsByPair.values()].flatMap((relations): Array<NeighbourLink> => {
    const { sourceId, targetId } = relations[0]!.dependency
    const pairs = (cardsById.get(sourceId) ?? []).flatMap((from) =>
      (cardsById.get(targetId) ?? []).map((to) => ({ from, to, relations })),
    )
    // A component in a loop has two places: every step between two levels is a link there.
    const steps = pairs.filter(({ from, to }) => to.level === from.level + 1)
    if (steps.length > 0) return steps
    const cost = ({ from, to }: NeighbourLink) =>
      to.level > from.level ? to.level - from.level : 1000 + from.level - to.level
    return pairs.sort((a, b) => cost(a) - cost(b)).slice(0, 1)
  })
  return { levels, links }
}

/**
 * Keeps the relations with any of the tags and the components they join. Where those are not
 * connected to the centre by such relations, one path to it stays as context.
 */
export function filterNeighbourhood(
  { levels, links }: Neighbourhood,
  linkTags: ReadonlyArray<string>,
): Neighbourhood {
  const kept = links.flatMap((link): Array<NeighbourLink> | NeighbourLink => {
    const relations = link.relations.filter((r) => r.tags.some((t) => linkTags.includes(t.slug)))
    if (relations.length === 0) return []
    const tags = new Set(relations.flatMap((r) => r.tags))
    return { ...link, relations, matchingTags: [...tags].filter((t) => linkTags.includes(t.slug)) }
  })
  const joined = new Set(kept.flatMap((l) => [l.from, l.to]))
  /** The next card towards the centre, if the link leads from this card to one. */
  const inwardFrom = (card: NeighbourCard, { from, to }: NeighbourLink) => {
    const [self, other] = card.level < 0 ? [from, to] : [to, from]
    return self === card && Math.abs(other.level) === Math.abs(card.level) - 1 ? other : null
  }
  // From the outside in, so that a card added on the way is connected in its turn.
  const outsideIn = levels.flat().sort((a, b) => Math.abs(b.level) - Math.abs(a.level))
  for (const card of outsideIn) {
    if (card.level === 0 || !joined.has(card)) continue
    if (kept.some((l) => inwardFrom(card, l))) continue
    const inward = links.filter((l) => inwardFrom(card, l))
    const link = inward.find((l) => joined.has(inwardFrom(card, l)!)) ?? inward[0]
    if (!link) continue
    kept.push({ ...link, isContext: true })
    joined.add(inwardFrom(card, link)!)
  }
  return {
    levels: levels
      .map((cards) => cards.filter((c) => c.level === 0 || joined.has(c)))
      .filter((cards) => cards.length > 0),
    links: kept,
  }
}

export interface LinkTagOption {
  readonly tag: TagItem
  /** Links with it. Filtering by it leaves these, and the paths from them to the centre. */
  readonly count: number
  readonly selected: boolean
}

/** The relation tags in use in an unfiltered neighbourhood, and those already selected. */
export function listLinkTagOptions(
  { links }: Neighbourhood,
  tags: ReadonlyArray<TagItem>,
  selected: ReadonlyArray<string>,
): Array<LinkTagOption> {
  return tags
    .filter((t) => t.scope === 'dependency')
    .map((tag) => ({
      tag,
      count: new Set(
        links
          .filter((l) => l.relations.some((r) => r.tags.includes(tag)))
          .map((l) => l.relations),
      ).size,
      selected: selected.includes(tag.slug),
    }))
    .filter((o) => o.count > 0 || o.selected)
    .sort((a, b) => a.tag.name.localeCompare(b.tag.name))
}
