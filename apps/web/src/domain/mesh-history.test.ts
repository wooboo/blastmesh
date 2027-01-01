import { describe, expect, it } from 'vitest'
import { buildHistoryView, buildMeshHistory, listHistorySubjects } from './mesh-history'
import type { ComponentHistoryEntry, ComponentItem, TagItem } from './schema'

const HOUR = 3_600_000
const NOW = Date.parse('2027-01-01T12:00:00.000Z')
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString()

const tag = (slug: string): TagItem => ({
  id: `t:${slug}`,
  scope: 'node',
  slug,
  name: slug.toUpperCase(),
  description: '',
  color: '#123456',
  lineWidth: null,
  lineStyle: null,
  animationType: null,
  alertLevel: slug === 'backup.failing' ? 'warning' : null,
  computedRule: null,
  createdAt: at(100),
  updatedAt: at(100),
})
const TAGS = ['s.up', 's.down', 'backup.failing', 'core'].map(tag)

const component = (
  slug: string,
  tags: ReadonlyArray<string>,
  customFields: ComponentItem['customFields'] = {},
) =>
  ({
    id: `c:${slug}`,
    slug,
    name: slug,
    tagIds: tags.map((t) => `t:${t}`),
    customFields,
  }) as unknown as ComponentItem

const entry = (
  slug: string,
  hoursAgo: number,
  change: Partial<ComponentHistoryEntry>,
): ComponentHistoryEntry => ({
  id: `${slug}-${hoursAgo}`,
  componentId: `c:${slug}`,
  kind: 'probe',
  actor: 'probe',
  tagsAdded: [],
  tagsRemoved: [],
  fieldChanges: [],
  createdAt: at(hoursAgo),
  ...change,
})

const COMPONENTS = [
  component('api', ['s.up', 'core'], { 'r.latency_ms': 20, 'r.checked_at': at(0), mode: 'b' }),
  component('db', ['s.up'], { mode: 'a' }),
  component('new', ['s.up']),
]
const ENTRIES = [
  entry('api', 20, { tagsAdded: ['s.down'], tagsRemoved: ['s.up'] }),
  entry('api', 19, { tagsAdded: ['s.up'], tagsRemoved: ['s.down'] }),
  entry('api', 6, { fieldChanges: [{ key: 'mode', before: 'a', after: 'b' }] }),
  entry('api', 2, { fieldChanges: [{ key: 'r.latency_ms', before: 10, after: 900 }] }),
  entry('api', 1.99, { fieldChanges: [{ key: 'r.latency_ms', before: 900, after: 20 }] }),
  entry('new', 6, { kind: 'created', tagsAdded: ['s.up'] }),
]

function history(hours: number, measurements: ReadonlyArray<string> = []) {
  return buildMeshHistory({
    components: COMPONENTS,
    tags: TAGS,
    entries: ENTRIES.filter((e) => Date.parse(e.createdAt) >= NOW - hours * HOUR),
    recordedFrom: new Map([
      ['c:api', at(48)],
      ['c:db', at(48)],
      ['c:new', at(6)],
    ]),
    startMs: NOW - hours * HOUR,
    endMs: NOW,
    measurements,
    nowMs: NOW,
  })
}

function view(
  hours: number,
  options: Partial<Parameters<typeof buildHistoryView>[0]>,
  measurements?: ReadonlyArray<string>,
) {
  return buildHistoryView({
    history: history(hours, measurements),
    components: COMPONENTS,
    tags: TAGS,
    fieldDefs: [],
    tagSlugs: [],
    fieldKeys: [],
    groupBy: 'subject',
    hideAbsent: true,
    onlyChanged: false,
    ...options,
  })
}
const slugs = (v: ReturnType<typeof view>) => v.sections.map((s) => s.rows.map((r) => r.slug))

describe('history of many components', () => {
  it('hides components that did not have the tag in the chosen period', () => {
    expect(slugs(view(24, { tagSlugs: ['s.down'] }))).toEqual([['api']])
    expect(view(24, { tagSlugs: ['s.down'] }).hidden).toBe(2)
    // The outage ended before this period.
    expect(slugs(view(12, { tagSlugs: ['s.down'] }))).toEqual([])
    expect(slugs(view(12, { tagSlugs: ['s.down'], hideAbsent: false }))).toEqual([
      ['api', 'db', 'new'],
    ])
  })

  it('puts tags with one prefix in one row and keeps rows on one time axis', () => {
    const both = view(24, { tagSlugs: ['s.up', 's.down'] })
    expect(both.sections.map((s) => s.title)).toEqual(['s'])
    const beats = both.sections[0]!.rows.map((r) =>
      r.track.kind === 'tags' ? r.track.tags.beats.map((b) => b.startMs) : [],
    )
    expect(beats[0]).toHaveLength(60)
    expect(beats[1]).toEqual(beats[0])
    const api = both.sections[0]!.rows[0]!
    expect(api.changed).toBe(true)
    expect(api.track.kind === 'tags' && api.track.tags.members.map((m) => m.activePct)).toEqual([
      4.2, 95.8,
    ])
  })

  it('does not claim anything about the time before a component was recorded', () => {
    const row = view(24, { tagSlugs: ['s.up'] }).sections[0]!.rows.find((r) => r.slug === 'new')!
    if (row.track.kind !== 'tags') throw new Error('expected tags')
    expect(row.track.tags.beats.filter((b) => b.isRecorded)).toHaveLength(15)
    expect(row.track.tags.activePct).toBe(100)
    expect(row.changed).toBe(false)
  })

  it('shows only what changed, and groups by component', () => {
    const v = view(24, {
      tagSlugs: ['s.up', 's.down', 'core'],
      fieldKeys: ['mode'],
      onlyChanged: true,
      groupBy: 'component',
    })
    expect(v.sections.map((s) => [s.title, s.rows.map((r) => r.subject)])).toEqual([
      ['api', ['s', 'mode']],
    ])
  })

  it('returns measurements only on request and keeps short peaks', () => {
    expect(history(24).components[0]!.series).toEqual({})
    expect(history(24).components[0]!.entries).toHaveLength(3)
    const v = view(24, { fieldKeys: ['r.latency_ms'] }, ['r.latency_ms'])
    expect(slugs(v)).toEqual([['api']])
    expect(v.sections[0]!.rows[0]!.track).toMatchObject({ kind: 'number', max: 900 })
  })

  it('offers tags and properties that are or were in use, problems first', () => {
    const options = listHistorySubjects(history(24), TAGS, [])
    expect(options.tags.map((t) => t.value)).toEqual(['core', 's.down', 's.up'])
    expect(options.fields.map((f) => f.value)).toEqual(['mode', 'r.latency_ms'])
  })
})
