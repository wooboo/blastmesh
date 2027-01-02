import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { DEPENDENCY_IMPACT_META } from '@/domain/impact'
import type { NeighbourCard, Neighbourhood, NeighbourLink } from '@/domain/mesh-navigation'
import { mixTagStyles } from '@/domain/tag-style'

const ARROW = 7

export function cardKey({ item, level }: NeighbourCard): string {
  return `${level}:${item.component.id}`
}

export function linkTags(link: NeighbourLink) {
  return [...new Set(link.relations.flatMap((r) => r.tags))]
}

export function linkTypes(link: NeighbourLink): string {
  const impacts = new Set(
    link.relations.map((r) => DEPENDENCY_IMPACT_META[r.dependency.impact].label),
  )
  return [...impacts].join(', ')
}

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

/** Where the cards are over the drawing, for every element with a `data-card` key beside it. */
function useCardBoxes(
  svgRef: RefObject<SVGSVGElement | null>,
  neighbourhood: Neighbourhood,
): ReadonlyMap<string, Box> {
  const [boxes, setBoxes] = useState<ReadonlyMap<string, Box>>(new Map())
  useLayoutEffect(() => {
    // The parent's own ref is not set yet when this first runs.
    const container = svgRef.current?.parentElement
    if (!container) return
    function measure() {
      const origin = container!.getBoundingClientRect()
      const cards = container!.querySelectorAll<HTMLElement>('[data-card]')
      setBoxes(
        new Map(
          [...cards].map((card) => {
            const { left, top, width, height } = card.getBoundingClientRect()
            return [
              card.dataset.card!,
              { left: left - origin.left, top: top - origin.top, width, height },
            ]
          }),
        ),
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [svgRef, neighbourhood])
  return boxes
}

/** Leans towards the other end, so that many links of one card do not share a point. */
function anchorX(box: Box, other: Box): number {
  const centre = box.left + box.width / 2
  const reach = box.width * 0.38
  const wanted = other.left + other.width / 2
  return Math.max(centre - reach, Math.min(centre + reach, wanted))
}

/** Leaves and arrives vertically. `down` is the direction the arrow points in. */
function route(from: Box, to: Box): { path: string; x: number; y: number; down: boolean } {
  const x1 = anchorX(from, to)
  const x2 = anchorX(to, from)
  const fromBottom = from.top + from.height
  const toBottom = to.top + to.height
  if (to.top >= fromBottom) {
    const end = to.top - ARROW
    const bend = Math.max(12, (end - fromBottom) / 2)
    return {
      path: `M${x1},${fromBottom} C${x1},${fromBottom + bend} ${x2},${end - bend} ${x2},${end}`,
      x: x2,
      y: to.top,
      down: true,
    }
  }
  const end = toBottom + ARROW
  // Neighbours in one row are joined by an arc below them.
  const isSameRow = from.top < toBottom
  const start = isSameRow ? fromBottom : from.top
  const bend = isSameRow ? 16 : Math.max(12, (start - end) / 2)
  return {
    path: `M${x1},${start} C${x1},${start + (isSameRow ? bend : -bend)} ${x2},${end + bend} ${x2},${end}`,
    x: x2,
    y: toBottom,
    down: false,
  }
}

/**
 * The lines behind the cards. For the mouse only: the same links can be opened from the
 * cards, so assistive technology does not need them.
 */
export function NeighbourhoodLinks({
  neighbourhood,
  activeCard,
  onOpenLink,
}: {
  readonly neighbourhood: Neighbourhood
  /** Links of the other cards fade while one is pointed at. */
  readonly activeCard: string | null
  readonly onOpenLink: (link: NeighbourLink) => void
}) {
  const svgRef = useRef<SVGSVGElement>(null)
  const boxes = useCardBoxes(svgRef, neighbourhood)
  return (
    <svg
      ref={svgRef}
      aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full"
    >
      {neighbourhood.links.map((link) => {
        const fromKey = cardKey(link.from)
        const toKey = cardKey(link.to)
        const from = boxes.get(fromKey)
        const to = boxes.get(toKey)
        if (!from || !to) return null
        const tags = linkTags(link)
        const style = mixTagStyles(link.matchingTags ?? tags)
        const isSoftOnly =
          link.relations.length > 0 &&
          link.relations.every((r) => r.dependency.impact === 'soft')
        const hasTagStyle = Boolean(
          style && (style.color || style.lineWidth !== null || style.lineStyle !== null),
        )
        const color = (!link.isContext && style?.color) || 'var(--muted-foreground)'
        const width = link.isContext
          ? 1.5
          : (style?.lineWidth ?? (isSoftOnly ? 1.2 : 1.5))
        const dasharray =
          style?.strokeDasharray ??
          (isSoftOnly && !style?.lineStyle ? '3 5' : undefined)
        const { path, x, y, down } = route(from, to)
        const base = y + (down ? -ARROW : ARROW)
        const isFaded = activeCard !== null && activeCard !== fromKey && activeCard !== toKey
        return (
          <g
            key={`${fromKey}>${toKey}`}
            className="transition-opacity"
            opacity={
              isFaded
                ? 0.12
                : link.isContext
                  ? 0.45
                  : activeCard === null
                    ? isSoftOnly && !hasTagStyle
                      ? 0.42
                      : 0.7
                    : 1
            }
          >
            <path
              d={path}
              fill="none"
              stroke={color}
              strokeWidth={width}
              strokeDasharray={dasharray}
            />
            {style?.isDouble && !link.isContext && (
              <path d={path} fill="none" stroke="var(--background)" strokeWidth={width / 3} />
            )}
            <polygon
              points={`${x - ARROW * 0.7},${base} ${x + ARROW * 0.7},${base} ${x},${y}`}
              fill={color}
            />
            <path
              d={path}
              fill="none"
              stroke="transparent"
              strokeWidth={12}
              className="cursor-pointer [pointer-events:stroke]"
              onClick={() => onOpenLink(link)}
            >
              <title>
                {`${link.to.item.component.name} needs ${link.from.item.component.name}: ${[
                  ...tags.map((t) => t.name),
                  linkTypes(link),
                ].join(' · ')}`}
              </title>
            </path>
          </g>
        )
      })}
    </svg>
  )
}
