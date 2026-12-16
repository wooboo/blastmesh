import { describe, expect, it } from 'vitest'
import {
  CALENDAR_SEARCH_DEFAULTS,
  MESH_SEARCH_DEFAULTS,
  formatMultiFilter,
  parseCalendarSearch,
  parseMeshSearch,
  parseMultiFilter,
  stripDefaultCalendarSearch,
  stripDefaultMeshSearch,
} from './schema'

describe('URL search schemas', () => {
  it('applies defaults for empty mesh search params', () => {
    expect(parseMeshSearch({})).toEqual(MESH_SEARCH_DEFAULTS)
  })

  it('ignores invalid enum values and falls back to defaults', () => {
    expect(
      parseMeshSearch({
        mode: 'invalid',
        events: 'nope',
        q: 'ledger',
      }),
    ).toEqual({
      ...MESH_SEARCH_DEFAULTS,
      q: 'ledger',
    })
  })

  it('round-trips non-default mesh search params and strips defaults', () => {
    const parsed = parseMeshSearch({
      q: 'cards',
      team: 'Payments',
      mode: 'only_mine',
      display: 'hide',
      events: 'planned',
      depTag: 'business',
      nodeTag: 'pci-dss',
      selected: 'mobile-banking',
    })
    const stripped = stripDefaultMeshSearch(parsed)
    expect(stripped).toEqual({
      q: 'cards',
      team: 'Payments',
      mode: 'only_mine',
      display: 'hide',
      events: 'planned',
      depTag: 'business',
      nodeTag: 'pci-dss',
      selected: 'mobile-banking',
    })
    expect(parseMeshSearch(stripped)).toEqual(parsed)
    expect(stripDefaultMeshSearch(MESH_SEARCH_DEFAULTS)).toEqual({})
  })

  it('handles calendar search defaults and boolean string coercion', () => {
    expect(parseCalendarSearch({})).toEqual(CALENDAR_SEARCH_DEFAULTS)
    const parsed = parseCalendarSearch({
      kind: 'planned_downtime',
      monitoredOnly: 'true',
    })
    expect(parsed).toEqual({
      graph: 'default',
      kind: 'planned_downtime',
      monitoredOnly: true,
    })
    expect(stripDefaultCalendarSearch(parsed)).toEqual({
      kind: 'planned_downtime',
      monitoredOnly: true,
    })
    expect(stripDefaultCalendarSearch(CALENDAR_SEARCH_DEFAULTS)).toEqual({})
  })

  it('parses and formats comma-separated multi-select filter values', () => {
    expect(parseMultiFilter('all')).toEqual([])
    expect(parseMultiFilter('')).toEqual([])
    expect(parseMultiFilter('probe-up, probe-down,probe-up,all')).toEqual([
      'probe-up',
      'probe-down',
    ])
    expect(formatMultiFilter([])).toBe('all')
    expect(formatMultiFilter(['Core Infra', 'Apps', 'Core Infra'])).toBe(
      'Core Infra,Apps',
    )
    const multiMesh = parseMeshSearch({
      team: 'Core Infra,Apps',
      nodeTag: 'probe-up,probe-down',
      depTag: 'network,http',
    })
    expect(parseMultiFilter(multiMesh.team)).toEqual(['Core Infra', 'Apps'])
    expect(parseMultiFilter(multiMesh.nodeTag)).toEqual([
      'probe-up',
      'probe-down',
    ])
    expect(parseMultiFilter(multiMesh.depTag)).toEqual(['network', 'http'])
  })
})
