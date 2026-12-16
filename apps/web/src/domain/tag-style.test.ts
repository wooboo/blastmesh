import { describe, expect, it } from 'vitest'
import { mixHexColors, mixTagStyles } from './tag-style'

describe('tag style mixing', () => {
  it('returns null for empty tags or tags with no style properties set', () => {
    expect(mixTagStyles([])).toBeNull()
    expect(
      mixTagStyles([
        { color: null, lineWidth: null, lineStyle: null, animationType: null },
      ]),
    ).toBeNull()
  })

  it('composes partial properties across multiple tags without overriding unset fields', () => {
    const mixed = mixTagStyles([
      // Tag 1: color only
      { color: '#2563eb', lineWidth: null, lineStyle: null, animationType: null },
      // Tag 2: line style + animation only
      { color: null, lineWidth: null, lineStyle: 'dotted', animationType: 'flow' },
      // Tag 3: thickness + second color
      { color: '#16a34a', lineWidth: 4, lineStyle: null, animationType: null },
    ])

    expect(mixed).not.toBeNull()
    expect(mixed!.colors).toEqual(['#2563eb', '#16a34a'])
    expect(mixed!.color).toBe(mixHexColors(['#2563eb', '#16a34a']))
    expect(mixed!.lineWidth).toBe(4)
    expect(mixed!.lineStyle).toBe('dotted')
    expect(mixed!.strokeDasharray).toBe('2.5 5')
    expect(mixed!.animationType).toBe('flow')
    expect(mixed!.cssGradient).toBe('linear-gradient(90deg, #2563eb, #16a34a)')
  })

  it('prioritizes double line style and beam animation when multiple tags conflict', () => {
    const mixed = mixTagStyles([
      { color: '#2563eb', lineWidth: 2, lineStyle: 'dashed', animationType: 'flow' },
      { color: null, lineWidth: 3, lineStyle: 'double', animationType: 'beam' },
    ])

    expect(mixed!.lineStyle).toBe('double')
    expect(mixed!.isDouble).toBe(true)
    expect(mixed!.lineWidth).toBe(3)
    expect(mixed!.animationType).toBe('beam')
  })
})
