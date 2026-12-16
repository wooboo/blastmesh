import { describe, expect, it } from 'vitest'
import {
  CALENDAR_SEARCH_DEFAULTS,
  MESH_SEARCH_DEFAULTS,
  parseCalendarSearch,
  parseMeshSearch,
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
      kind: 'planned_downtime',
      monitoredOnly: true,
    })
    expect(stripDefaultCalendarSearch(parsed)).toEqual({
      kind: 'planned_downtime',
      monitoredOnly: true,
    })
    expect(stripDefaultCalendarSearch(CALENDAR_SEARCH_DEFAULTS)).toEqual({})
  })
})
