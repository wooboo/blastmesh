import { Search, Sparkles } from 'lucide-react'
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react'
import { DEPENDENCY_IMPACT_META } from '@/domain/impact'
import type { DependencyItem, ImpactSeverity, TagItem } from '@/domain/schema'
import type { MixedTagStyle } from '@/domain/tag-style'
import { SEVERITY_STYLES } from './status-styles'

export interface ImpactEdgeData extends Record<string, unknown> {
  readonly edgeSlugKey: string
  readonly sourceName: string
  readonly targetName: string
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly depTags: ReadonlyArray<TagItem>
  readonly mixedStyle: MixedTagStyle | null
  readonly graphFields: ReadonlyArray<{ readonly label: string; readonly value: string }>
  readonly activeSeverity: ImpactSeverity | null
  readonly plannedSeverity: ImpactSeverity | null
  readonly reachesMonitored: boolean
  readonly isBidirectional: boolean
  readonly isReverse: boolean
  readonly isHovered: boolean
  readonly isSelected: boolean
  readonly isPathHighlighted?: boolean
  readonly dimmed: boolean
  readonly eventFilter: 'all' | 'active' | 'planned'
  readonly onInspect?: (edgeSlugKey: string) => void
}

export type BlastMeshEdge = Edge<ImpactEdgeData, 'impact'>

function computeBowedPath(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  bendSign: 1 | -1,
): { path: string; labelX: number; labelY: number } {
  const dx = tx - sx
  const dy = ty - sy
  const len = Math.hypot(dx, dy) || 1
  const nx = -dy / len
  const ny = dx / len
  const offset = Math.min(68, Math.max(40, len * 0.22)) * bendSign
  const cx = (sx + tx) / 2 + nx * offset
  const cy = (sy + ty) / 2 + ny * offset
  const labelX = 0.25 * sx + 0.5 * cx + 0.25 * tx
  const labelY = 0.25 * sy + 0.5 * cy + 0.25 * ty
  return {
    path: `M ${sx} ${sy} Q ${cx} ${cy} ${tx} ${ty}`,
    labelX,
    labelY,
  }
}

export function ImpactEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps<BlastMeshEdge>) {
  const isBidirectional = data?.isBidirectional ?? false
  const isReverse = data?.isReverse ?? false

  let edgePath: string
  let labelX: number
  let labelY: number

  if (isBidirectional) {
    const bowed = computeBowedPath(sourceX, sourceY, targetX, targetY, -1)
    edgePath = bowed.path
    labelX = bowed.labelX
    labelY = bowed.labelY
  } else {
    const [p, lx, ly] = getBezierPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
    })
    edgePath = p
    labelX = lx
    labelY = ly
  }

  if (!data) {
    return <BaseEdge id={id} path={edgePath} />
  }

  const {
    sourceName,
    targetName,
    dependencies,
    depTags,
    mixedStyle,
    graphFields,
    activeSeverity,
    plannedSeverity,
    reachesMonitored,
    isHovered,
    isSelected,
    isPathHighlighted = false,
    dimmed,
    eventFilter,
    onInspect,
  } = data

  const emphasized = isHovered || isSelected

  const isSoftOnly =
    dependencies.length > 0 && dependencies.every((d) => d.impact === 'soft')
  const hasTagStyle = Boolean(
    mixedStyle &&
      (mixedStyle.color !== null ||
        mixedStyle.lineWidth !== null ||
        mixedStyle.lineStyle !== null ||
        mixedStyle.animationType !== null),
  )

  const showActive = activeSeverity !== null && eventFilter !== 'planned'
  const hasPlannedDowntime =
    plannedSeverity !== null && plannedSeverity !== 'release'
  const showPlanned = hasPlannedDowntime && eventFilter !== 'active'
  const hasDowntime = !isSoftOnly && (showActive || showPlanned) && !dimmed

  const severityColor = showActive
    ? SEVERITY_STYLES[activeSeverity!].colorVar
    : showPlanned
      ? SEVERITY_STYLES[plannedSeverity!].colorVar
      : null

  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '_')
  const markerId = `blastmesh-arrow-${safeId}`
  const gradId = `blastmesh-grad-${safeId}`
  const hasMultiTagGradient =
    !dimmed && !hasDowntime && (mixedStyle?.colors.length ?? 0) > 1

  const tagMixedColor = mixedStyle?.color ?? null
  const solidStrokeColor = hasDowntime
    ? severityColor!
    : !dimmed && tagMixedColor
      ? tagMixedColor
      : 'var(--muted-foreground)'

  const strokeRef = hasMultiTagGradient ? `url(#${gradId})` : solidStrokeColor

  // Mix tag width with downtime & hover/selection emphasis; soft edges stay visually lighter unless styled by a tag
  const baseWidth = mixedStyle?.lineWidth ?? (isSoftOnly ? 1.25 : 1.75)
  const rawWidth = hasDowntime
    ? Math.max(reachesMonitored ? 3.25 : 2.5, baseWidth)
    : baseWidth
  const strokeWidth = emphasized ? rawWidth + 1.25 : rawWidth

  // Mix tag line style (solid / dashed / dotted / double)
  const isDouble = !dimmed && Boolean(mixedStyle?.isDouble)
  const tagAnim = !dimmed ? mixedStyle?.animationType ?? null : null

  const needsDashForAnim = tagAnim === 'flow' || tagAnim === 'marching'
  const softDefaultDash =
    isSoftOnly && !mixedStyle?.lineStyle ? '3 5' : undefined
  const strokeDasharray = hasDowntime
    ? mixedStyle?.strokeDasharray ?? (showActive ? '7 5' : '6 6')
    : mixedStyle?.strokeDasharray ??
      (needsDashForAnim ? '7 5' : softDefaultDash)

  const animClass = hasDowntime
    ? showActive
      ? 'blastmesh-edge-active'
      : 'blastmesh-edge-planned'
    : tagAnim === 'flow'
      ? 'blastmesh-edge-tag-flow'
      : tagAnim === 'marching'
        ? 'blastmesh-edge-tag-marching'
        : tagAnim === 'pulse'
          ? 'blastmesh-edge-tag-pulse'
          : undefined

  const showBeamDot =
    !dimmed && ((hasDowntime && reachesMonitored) || tagAnim === 'beam')

  const lineOpacity = emphasized
    ? 1
    : dimmed
      ? 0.1
      : isPathHighlighted
        ? 0.95
        : hasDowntime
          ? 1
          : tagMixedColor || isDouble || tagAnim
            ? 0.72
            : isSoftOnly && !hasTagStyle
              ? 0.28
              : 0.45

  const dirArrow = isReverse ? '←' : '→'
  const uniqueImpacts = Array.from(new Set(dependencies.map((d) => d.impact)))

  return (
    <>
      <defs>
        {hasMultiTagGradient && mixedStyle && (
          <linearGradient
            id={gradId}
            gradientUnits="userSpaceOnUse"
            x1={sourceX}
            y1={sourceY}
            x2={targetX}
            y2={targetY}
          >
            {mixedStyle.colors.map((c, idx) => (
              <stop
                key={`${c}-${idx}`}
                offset={`${(idx / (mixedStyle.colors.length - 1)) * 100}%`}
                stopColor={c}
              />
            ))}
          </linearGradient>
        )}
        <marker
          id={markerId}
          viewBox="0 0 12 12"
          refX="10.5"
          refY="6"
          markerWidth={hasDowntime ? '13' : '11'}
          markerHeight={hasDowntime ? '13' : '11'}
          orient="auto"
          markerUnits="userSpaceOnUse"
        >
          <path
            d="M 1 1.5 L 11 6 L 1 10.5 L 3.2 6 Z"
            fill={solidStrokeColor}
            fillOpacity={
              dimmed ? 0.16 : hasDowntime ? 1 : isSoftOnly && !hasTagStyle ? 0.45 : 0.8
            }
          />
        </marker>
      </defs>

      {/* Soft highlight halo when hovered or selected */}
      {emphasized && (
        <path
          d={edgePath}
          fill="none"
          stroke={solidStrokeColor}
          strokeWidth={strokeWidth + 6}
          strokeLinecap="round"
          opacity={isSelected ? 0.28 : 0.16}
          style={{ pointerEvents: 'none' }}
        />
      )}

      {/* Soft halo under downtime edges, or double-line outer rail */}
      {isDouble ? (
        <>
          <path
            d={edgePath}
            fill="none"
            stroke={strokeRef}
            strokeWidth={strokeWidth + 3.5}
            opacity={lineOpacity}
            className={animClass === 'blastmesh-edge-tag-pulse' ? animClass : undefined}
            style={{ pointerEvents: 'none' }}
          />
          <path
            d={edgePath}
            fill="none"
            stroke="var(--background)"
            strokeWidth={Math.max(1.5, strokeWidth - 0.5)}
            opacity={dimmed && !emphasized ? 0.2 : 1}
            style={{ pointerEvents: 'none' }}
          />
          <BaseEdge
            id={`${id}-base`}
            path={edgePath}
            interactionWidth={22}
            markerEnd={`url(#${markerId})`}
            style={{
              stroke: 'transparent',
              strokeWidth: 1,
              cursor: 'pointer',
            }}
          />
        </>
      ) : (
        <BaseEdge
          id={`${id}-base`}
          path={edgePath}
          interactionWidth={22}
          markerEnd={`url(#${markerId})`}
          style={{
            stroke: hasDowntime
              ? `color-mix(in oklch, ${solidStrokeColor} 28%, transparent)`
              : strokeRef,
            strokeWidth: hasDowntime ? strokeWidth + 2.5 : strokeWidth,
            strokeDasharray: hasDowntime ? undefined : strokeDasharray,
            strokeLinecap: 'round',
            opacity: lineOpacity,
            cursor: 'pointer',
          }}
        />
      )}

      {/* Animated overlay for downtime OR animated tag lines */}
      {(hasDowntime || (animClass && !isDouble)) && (
        <path
          id={id}
          d={edgePath}
          fill="none"
          markerEnd={`url(#${markerId})`}
          className={animClass}
          style={{
            stroke: strokeRef,
            strokeWidth,
            strokeDasharray,
            opacity: lineOpacity,
            strokeLinecap: 'round',
            pointerEvents: 'none',
          }}
        />
      )}

      {/* Traveling directional beam dot */}
      {showBeamDot && (
        <circle
          r={4}
          fill={solidStrokeColor}
          className="motion-reduce:hidden"
          style={{ pointerEvents: 'none' }}
        >
          <animateMotion
            dur={showActive ? '1.35s' : tagAnim === 'beam' ? '1.8s' : '2.4s'}
            repeatCount="indefinite"
            path={edgePath}
          />
        </circle>
      )}

      {/* Show floating edge details box ONLY on hover or when selected */}
      {emphasized && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: isSelected ? 'auto' : 'none',
              zIndex: isSelected ? 45 : 40,
            }}
            className="nodrag nopan"
          >
            <div
              onDoubleClick={(e) => {
                e.stopPropagation()
                onInspect?.(data.edgeSlugKey)
              }}
              className="flex flex-col items-center gap-1 rounded-lg border bg-card/95 px-2.5 py-1.5 text-[10px] font-medium shadow-md backdrop-blur-xs"
              style={{
                borderColor: hasDowntime
                  ? solidStrokeColor
                  : isSelected
                    ? 'var(--primary)'
                    : tagMixedColor
                      ? `color-mix(in oklch, ${tagMixedColor} 60%, var(--border))`
                      : 'var(--border)',
                maxWidth: '280px',
              }}
            >
              <div className="flex max-w-full items-center gap-1.5 text-[10px] font-semibold text-foreground">
                <span className="truncate">{sourceName}</span>
                <span
                  className="shrink-0 font-bold leading-none"
                  style={{ color: solidStrokeColor }}
                  aria-hidden="true"
                >
                  {dirArrow}
                </span>
                <span className="truncate">{targetName}</span>
                {isSelected && onInspect && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onInspect(data.edgeSlugKey)
                    }}
                    title="Inspect & edit edge details"
                    aria-label="Inspect & edit edge details"
                    className="nodrag nopan ml-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded bg-primary/15 text-primary hover:bg-primary/25"
                  >
                    <Search className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-1">
                {depTags.length > 0 ? (
                  depTags.map((tag) => (
                    <span
                      key={tag.id}
                      className="inline-flex items-center gap-1 rounded px-1 py-px leading-tight"
                      style={{
                        color: tag.color ?? 'var(--foreground)',
                        backgroundColor: tag.color
                          ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                          : 'var(--muted)',
                      }}
                    >
                      {tag.computedRule ? (
                        <Sparkles className="h-2.5 w-2.5 shrink-0" />
                      ) : tag.color ? (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                      ) : null}
                      <span>{tag.name}</span>
                    </span>
                  ))
                ) : (
                  <span className="text-muted-foreground">
                    {uniqueImpacts
                      .map((imp) => DEPENDENCY_IMPACT_META[imp].label)
                      .join(' · ')}
                  </span>
                )}
                {graphFields.map((gf) => (
                  <span
                    key={`${gf.label}:${gf.value}`}
                    className="rounded bg-muted px-1 py-px text-[9px] text-muted-foreground"
                  >
                    {gf.value}
                  </span>
                ))}
              </div>

              {!isSelected && (
                <span className="text-[9px] font-normal text-muted-foreground">
                  Click to pin · Double-click for details
                </span>
              )}
            </div>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
}
