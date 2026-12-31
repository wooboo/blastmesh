import { describe, expect, it } from 'vitest'
import { defaultAlertLevel } from './alert-tags'
import {
  buildMeshIndex,
  buildNeighbourhood,
  filterMesh,
  filterNeighbourhood,
  listFacetOptions,
  listLinkTagOptions,
  searchMesh,
  type MeshIndexSource,
} from './mesh-navigation'

const tag = (slug: string, scope: 'node' | 'dependency' = 'node') => ({
  id: slug, slug, name: slug, scope, color: null, description: `About ${slug}`,
  alertLevel: scope === 'node' ? defaultAlertLevel(slug) : null,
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
    tag('data', 'dependency'), tag('spare', 'dependency'),
  ],
  components: [
    comp('box', 'Big box', 'Core', ['critical', 'probe.status.up'], { 'net.ip': '192.0.2.7' }),
    comp('db', 'Database', 'Core', ['critical', 'probe.status.down']),
    comp('wiki', 'Team wiki', 'Apps', ['probe.status.up'], {
      'checkin.backup.last_at': '2030', 'checkin.backup.max_age_minutes': 60,
      'checkin.backup.last_status': 'fail', 'checkin.backup.message': 'exit 1',
    }),
    comp('feed', 'Feed (wiki)', 'Apps'),
  ],
  dependencies: [
    dep('box', 'db', 'hosts'), dep('box', 'wiki', 'hosts'),
    dep('db', 'wiki', 'data'), dep('wiki', 'feed'), dep('feed', 'wiki'),
  ],
  computedTags: { nodeTagIdsByComponent: { wiki: ['job.failing', 'probe.status.up'] }, depTagIdsByDependency: { 'feed-wiki': ['data'] } },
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
    const { problems } = index.bySlug.get('wiki')!
    expect(problems.map((p) => [p.tag.slug, p.level, p.reason])).toEqual([
      ['job.failing', 'warning', 'Backup: exit 1'],
    ])
    expect(index.bySlug.get('db')!.problems).toEqual([])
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
  it('counts within the other facets, problems first, and leaves out unused and health tags', () => {
    expect(options('nodeTag')).toEqual(['job.failing:1', 'critical:2', 'night:1'])
    expect(options('nodeTag', { health: 'down' })).toEqual(['job.failing:0', 'critical:1', 'night:0'])
    expect(options('health', { health: 'down' })).toEqual(['down:1', 'attention:1', 'unknown:1', 'ok:1'])
  })
  it('keeps a selected value that matches nothing, so it can be switched off', () => {
    expect(options('nodeTag', { nodeTag: 'unused' })).toContain('unused:0')
    expect(options('host', { host: 'gone' })).toEqual(['box:2', 'gone:0'])
  })
})

describe('neighbourhood', () => {
  const build = (slug: string, steps: number, linkTags?: Array<string>) => {
    const all = buildNeighbourhood(index, index.bySlug.get(slug)!, steps)
    return linkTags ? filterNeighbourhood(all, linkTags) : all
  }
  const levels = (...args: Parameters<typeof build>) =>
    build(...args).levels.map((cards) => slugs(cards.map((c) => c.item)))
  const links = (...args: Parameters<typeof build>) =>
    build(...args)
      .links.map(({ from, to, isContext }) =>
        [from, to]
          .map((c) => `${c.item.component.slug}@${c.level}`)
          .join(isContext ? ' (>) ' : ' > '),
      )
      .sort()

  it('puts each component at its shortest distance and survives loops', () => {
    expect(levels('box', Infinity)).toEqual([['box'], ['db', 'wiki'], ['feed']])
    expect(levels('box', 1)).toEqual([['box'], ['db', 'wiki']])
    expect(levels('wiki', Infinity)).toEqual([['db', 'feed', 'box'], ['wiki'], ['feed']])
  })
  it('links siblings too, and a loop on both sides of the centre', () => {
    expect(links('box', 1)).toEqual(['box@0 > db@1', 'box@0 > wiki@1', 'db@1 > wiki@1'])
    expect(links('wiki', 1)).toEqual([
      'box@-1 > db@-1', 'box@-1 > wiki@0', 'db@-1 > wiki@0', 'feed@-1 > wiki@0', 'wiki@0 > feed@1',
    ])
  })
  it('keeps relations with a selected tag and what they join, computed tags included', () => {
    expect(levels('wiki', Infinity, ['hosts'])).toEqual([['db', 'box'], ['wiki']])
    expect(levels('wiki', Infinity, ['data'])).toEqual([['db', 'feed'], ['wiki']])
    expect(links('box', 1, ['hosts'])).toEqual(['box@0 > db@1', 'box@0 > wiki@1'])
    // db and wiki stay connected to box, although it only hosts them.
    expect(links('box', 1, ['data'])).toEqual(['box@0 (>) db@1', 'box@0 (>) wiki@1', 'db@1 > wiki@1'])
    expect(links('feed', Infinity, ['hosts'])).toEqual([
      'box@-2 > db@-2', 'box@-2 > wiki@-1', 'db@-2 (>) wiki@-1', 'wiki@-1 (>) feed@0',
    ])
    expect(levels('box', 1, ['spare'])).toEqual([['box']])
  })
  it('offers the relation tags in use and keeps a selected one', () => {
    const listed = (selected: Array<string>) =>
      listLinkTagOptions(build('box', 1), source.tags, selected).map((o) => `${o.tag.slug}:${o.count}`)
    expect(listed([])).toEqual(['data:1', 'hosts:2'])
    expect(listed(['spare'])).toEqual(['data:1', 'hosts:2', 'spare:0'])
  })
})
