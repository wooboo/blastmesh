import { describe, expect, it } from 'vitest'
import type { MeshSnapshot } from '@/server/service'
import { countNodeTags } from './tag-filter'

const tag = (id: string, scope: 'node' | 'dependency' = 'node') => ({ id, slug: id, name: id, scope })
const snapshot = {
  tags: [tag('up'), tag('core'), tag('unused'), tag('night'), tag('auth', 'dependency')],
  components: [
    { id: 'a', tagIds: ['core', 'up'] },
    { id: 'b', tagIds: [] },
  ],
  computedTags: { nodeTagIdsByComponent: { a: ['up'], b: ['up'] } },
  tagScheduleEval: { activeTagIdsByComponent: { b: ['night'] } },
} as unknown as MeshSnapshot
const summary = (selected: Array<string>) =>
  countNodeTags(snapshot, selected).map(({ tag: t, count }) => `${t.slug}:${count}`)

describe('countNodeTags', () => {
  it('counts each component once over manual, computed and scheduled tags', () => {
    expect(summary([])).toEqual(['core:1', 'night:1', 'up:2'])
  })

  it('keeps a selected tag that no component has, so it can be switched off', () => {
    expect(summary(['unused'])).toContain('unused:0')
  })
})
