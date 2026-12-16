import { describe, expect, it } from 'vitest'
import {
  groupFieldsByPrefix,
  isValidCustomFieldKey,
  parseFieldKey,
} from './field-groups'

describe('dot-prefixed custom field grouping', () => {
  it('validates flat and dot-separated keys while rejecting malformed dots', () => {
    expect(isValidCustomFieldKey('sla_tier')).toBe(true)
    expect(isValidCustomFieldKey('probe.http.url')).toBe(true)
    expect(isValidCustomFieldKey('probe.icmp.host')).toBe(true)
    expect(isValidCustomFieldKey('probe.result.latency_ms')).toBe(true)

    expect(isValidCustomFieldKey('.probe.host')).toBe(false)
    expect(isValidCustomFieldKey('probe.host.')).toBe(false)
    expect(isValidCustomFieldKey('probe..host')).toBe(false)
    expect(isValidCustomFieldKey('probe-host')).toBe(false)
  })

  it('groups fields by prefix with ungrouped General first', () => {
    const grouped = groupFieldsByPrefix([
      { key: 'probe.result.latency_ms' },
      { key: 'probe.http.url' },
      { key: 'probe.icmp.host' },
      { key: 'probe.result.http_status' },
      { key: 'sla_tier' },
      { key: 'net.ip' },
    ])

    expect(grouped.map((g) => g.title)).toEqual([
      'General',
      'net',
      'probe.http',
      'probe.icmp',
      'probe.result',
    ])
    expect(grouped[4]?.items.map((i) => i.key)).toEqual([
      'probe.result.http_status',
      'probe.result.latency_ms',
    ])
    expect(parseFieldKey('probe.http.url')).toEqual({
      fullKey: 'probe.http.url',
      group: 'probe.http',
      rootGroup: 'probe',
      leaf: 'url',
    })
  })
})
