import { describe, expect, it } from 'vitest'
import {
  buildMeshIndex,
  filterMesh,
  listFacetOptions,
  neighbourLevels,
  searchMesh,
  type MeshIndexSource,
} from './mesh-navigation'

const tag = (slug: string, scope: 'node' | 'dependency' = 'node') => ({
  id: slug, slug, name: slug, scope, color: null,
})
const comp = (id: string, name: string, team: string, tagIds: Array<string> = [], customFields = {}) => ({
  id, slug: id, name, team, description: '', tagIds, customFields,
})
const dep = (sourceId: string, targetId: string, ...tagIds: Array<string>) => ({
  id: `${sourceId}-${targetId}`, sourceId, targetId, tagIds,
})

// box hosts db and wiki; wiki needs db; feed needs wiki; feed and wiki form a loop.
const source = {
  tags: [
    tag('probe.status.up'), tag('probe.status.down'), tag('job.failing'),
    tag('critical'), tag('unused'), tag('night'), tag('hosts', 'dependency'),
  ],
  components: [
    comp('box', 'Big box', 'Core', ['critical', 'probe.status.up'], { 'net.ip': '192.0.2.7' }),
    comp('db', 'Database', 'Core', ['critical', 'probe.status.down']),
    comp('wiki', 'Team wiki', 'Apps', ['probe.status.up'], { 'checkin.backup.last_at': '2030' }),
    comp('feed', 'Feed (wiki)', 'Apps'),
  ],
  dependencies: [
    dep('box', 'db', 'hosts'), dep('box', 'wiki', 'hosts'),
    dep('db', 'wiki'), dep('wiki', 'feed'), dep('feed', 'wiki'),
  ],
  computedTags: { nodeTagIdsByComponent: { wiki: ['job.failing', 'probe.status.up'] } },
  tagScheduleEval: { activeTagIdsByComponent: { feed: ['night'] } },
  propagation: { components: {} },
} as unknown as MeshIndexSource
const index = buildMeshIndex(source)
const ALL = { health: 'all', nodeTag: 'all', host: 'all', team: 'all' }
const slugs = (items: ReadonlyArray<{ component: { slug: string } }>) => items.map((i) => i.component.slug)
const search = (q: string) => searchMesh(index.items, q).map((h) => [h.item.component.slug, h.reason])
const options = (key: 'health' | 'nodeTag' | 'host' | 'team', filters = {}) =>
  listFacetOptions(index, source.tags, { ...ALL, ...filters }, key).map((o) => `${o.value}:${o.count}`)

describe('mesh index', () => {
  it('derives health, hosts and dependents, most urgent first', () => {
    expect(index.items.map((i) => [i.component.slug, i.health, i.dependents])).toEqual([
      ['db', 'down', 2],
      ['wiki', 'attention', 1],
      ['feed', 'unknown', 1],
      ['box', 'ok', 3],
    ])
    expect(index.bySlug.get('wiki')!.hosts.map((h) => h.slug)).toEqual(['box'])
  })
})

describe('searchMesh', () => {
  it('ranks the start of the name first and says what else matched', () => {
    expect(search('wiki')).toEqual([['wiki', null], ['feed', null]])
    expect(search('192.0.2')).toEqual([['box', '192.0.2.7']])
    expect(search('on big')).toEqual([])
    expect(search('big')).toEqual([['box', null], ['db', 'on Big box'], ['wiki', 'on Big box']])
  })
  it('needs every word and skips probe and job bookkeeping', () => {
    expect(search('core critical')).toHaveLength(2)
    expect(search('core wiki')).toEqual([])
    expect(search('2030')).toEqual([])
    expect(search('  ')).toHaveLength(4)
  })
})

describe('facets', () => {
  it('matches any value in a facet and all facets together', () => {
    expect(slugs(filterMesh(index.items, { ...ALL, health: 'down,ok' }))).toEqual(['db', 'box'])
    expect(slugs(filterMesh(index.items, { ...ALL, host: 'box', team: 'Apps' }))).toEqual(['wiki'])
  })
  it('counts within the other facets and leaves out unused and health tags', () => {
    expect(options('nodeTag')).toEqual(['critical:2', 'night:1'])
    expect(options('nodeTag', { health: 'down' })).toEqual(['critical:1', 'night:0'])
    expect(options('health', { health: 'down' })).toEqual(['down:1', 'attention:1', 'unknown:1', 'ok:1'])
  })
  it('keeps a selected value that matches nothing, so it can be switched off', () => {
    expect(options('nodeTag', { nodeTag: 'unused' })).toContain('unused:0')
    expect(options('host', { host: 'gone' })).toEqual(['box:2', 'gone:0'])
  })
})

describe('neighbourLevels', () => {
  const levels = (slug: string, direction: 'upstream' | 'downstream', steps: number) =>
    neighbourLevels(index, index.bySlug.get(slug)!, direction, steps).map(slugs)
  it('puts each component at its shortest distance and survives loops', () => {
    expect(levels('box', 'downstream', Infinity)).toEqual([['db', 'wiki'], ['feed']])
    expect(levels('wiki', 'upstream', Infinity)).toEqual([['db', 'feed', 'box']])
    expect(levels('box', 'downstream', 1)).toHaveLength(1)
    expect(levels('box', 'upstream', 1)).toEqual([])
  })
})
