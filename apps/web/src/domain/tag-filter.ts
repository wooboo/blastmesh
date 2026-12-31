import type { MeshSnapshot } from '@/server/service'
import type { TagItem } from './schema'

export interface NodeTagCount {
  readonly tag: TagItem
  /** Components that carry the tag by hand, by rule, or by an active schedule. */
  readonly count: number
}

/** Node tags worth filtering by in this graph: used by a component, or already selected. */
export function countNodeTags(
  snapshot: Pick<MeshSnapshot, 'tags' | 'components' | 'computedTags' | 'tagScheduleEval'>,
  selectedSlugs: ReadonlyArray<string>,
): Array<NodeTagCount> {
  const counts = new Map<string, number>()
  for (const comp of snapshot.components) {
    const tagIds = new Set([
      ...comp.tagIds,
      ...(snapshot.computedTags.nodeTagIdsByComponent[comp.id] ?? []),
      ...(snapshot.tagScheduleEval.activeTagIdsByComponent[comp.id] ?? []),
    ])
    for (const id of tagIds) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return snapshot.tags
    .filter((t) => t.scope === 'node')
    .map((tag) => ({ tag, count: counts.get(tag.id) ?? 0 }))
    .filter(({ tag, count }) => count > 0 || selectedSlugs.includes(tag.slug))
    .sort((a, b) => a.tag.name.localeCompare(b.tag.name))
}
