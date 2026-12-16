import type { TagAnimationType, TagItem, TagLineStyle } from './schema'

export interface MixedTagStyle {
  readonly color: string | null
  readonly colors: ReadonlyArray<string>
  readonly lineWidth: number | null
  readonly lineStyle: TagLineStyle | null
  readonly animationType: TagAnimationType | null
  readonly strokeDasharray: string | undefined
  readonly isDouble: boolean
  readonly cssGradient: string | null
}

const LINE_STYLE_PRIORITY: Record<TagLineStyle, number> = {
  solid: 0,
  dotted: 1,
  dashed: 2,
  double: 3,
}

const ANIMATION_PRIORITY: Record<TagAnimationType, number> = {
  none: 0,
  pulse: 1,
  flow: 2,
  marching: 3,
  beam: 4,
}

export function parseHexColor(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '')
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ]
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    return [
      Number.parseInt(clean[0]! + clean[0]!, 16),
      Number.parseInt(clean[1]! + clean[1]!, 16),
      Number.parseInt(clean[2]! + clean[2]!, 16),
    ]
  }
  return null
}

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, '0')
}

export function mixHexColors(colors: ReadonlyArray<string>): string {
  const parsed = colors
    .map(parseHexColor)
    .filter((c): c is [number, number, number] => c !== null)

  if (parsed.length === 0) return colors[0] ?? '#64748b'
  if (parsed.length === 1) {
    const [r, g, b] = parsed[0]!
    return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`
  }

  let rSum = 0
  let gSum = 0
  let bSum = 0
  for (const [r, g, b] of parsed) {
    rSum += r * r
    gSum += g * g
    bSum += b * b
  }
  const n = parsed.length
  return `#${toHexByte(Math.sqrt(rSum / n))}${toHexByte(Math.sqrt(gSum / n))}${toHexByte(Math.sqrt(bSum / n))}`
}

export function mixTagStyles(
  tags: ReadonlyArray<
    Pick<TagItem, 'color' | 'lineWidth' | 'lineStyle' | 'animationType'>
  >,
): MixedTagStyle | null {
  if (tags.length === 0) return null

  const definedColors = Array.from(
    new Set(
      tags
        .map((t) => t.color)
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0),
    ),
  )
  const color = definedColors.length > 0 ? mixHexColors(definedColors) : null

  let lineWidth: number | null = null
  let lineStyle: TagLineStyle | null = null
  let animationType: TagAnimationType | null = null

  for (const tag of tags) {
    if (tag.lineWidth !== null) {
      const clamped = Math.max(1, Math.min(5, Math.round(tag.lineWidth)))
      lineWidth = lineWidth === null ? clamped : Math.max(lineWidth, clamped)
    }
    if (tag.lineStyle !== null) {
      if (
        lineStyle === null ||
        LINE_STYLE_PRIORITY[tag.lineStyle] > LINE_STYLE_PRIORITY[lineStyle]
      ) {
        lineStyle = tag.lineStyle
      }
    }
    if (tag.animationType !== null) {
      if (
        animationType === null ||
        ANIMATION_PRIORITY[tag.animationType] >
          ANIMATION_PRIORITY[animationType]
      ) {
        animationType = tag.animationType
      }
    }
  }

  if (
    color === null &&
    lineWidth === null &&
    lineStyle === null &&
    animationType === null
  ) {
    return null
  }

  const strokeDasharray =
    lineStyle === 'dashed'
      ? '9 5'
      : lineStyle === 'dotted'
        ? '2.5 5'
        : undefined

  const cssGradient =
    definedColors.length > 1
      ? `linear-gradient(90deg, ${definedColors.join(', ')})`
      : null

  return {
    color,
    colors: definedColors,
    lineWidth,
    lineStyle,
    animationType,
    strokeDasharray,
    isDouble: lineStyle === 'double',
    cssGradient,
  }
}
