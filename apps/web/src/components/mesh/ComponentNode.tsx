import { Handle, Position, type Node, type NodeProps } from '@xyflow/react'
import { useRef, useState } from 'react'
import { CalendarClock, Flame, Plus, Search, Sparkles, Star, Waypoints } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ComponentProblem } from '@/domain/alert-tags'
import type { ComponentImpactState } from '@/domain/propagation'
import type { ComponentItem, TagItem } from '@/domain/schema'
import type { MixedTagStyle } from '@/domain/tag-style'
import { cn } from '@/lib/utils'
import type { NeighborSide } from './layout'
import { ProblemBadges, problemColor } from './ProblemBadges'
import { SEVERITY_STYLES } from './status-styles'

export interface ComponentNodeData extends Record<string, unknown> {
  readonly component: ComponentItem
  readonly impact: ComponentImpactState
  readonly nodeTags: ReadonlyArray<TagItem>
  readonly problems: ReadonlyArray<ComponentProblem>
  readonly scheduledTagIds?: ReadonlyArray<string>
  readonly mixedStyle: MixedTagStyle | null
  readonly graphFields: ReadonlyArray<{
    readonly label: string
    readonly value: string
    readonly isAlert?: boolean
  }>
  readonly isSelected: boolean
  readonly isPathHighlighted?: boolean
  readonly dimmed: boolean
  readonly canEditGraph?: boolean
  readonly isConnecting?: boolean
  readonly onInspect?: (slug: string) => void
  readonly onAddFromNode?: (componentId: string, side: NeighborSide) => void
  readonly hasDowntimeInView: boolean
  readonly summaryHeadline: string | null
  readonly summarySubtext: string | null
  readonly externalRef: string | null
}

/** The name of a node; hovering over a name that does not fit shows all of it. */
function NodeName({ name, className }: { readonly name: string; readonly className: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        const el = ref.current
        setOpen(next && el !== null && el.scrollWidth > el.clientWidth)
      }}
    >
      <TooltipTrigger asChild>
        <div ref={ref} className={cn('truncate', className)}>
          {name}
        </div>
      </TooltipTrigger>
      <TooltipContent className="pointer-events-none" sideOffset={4}>
        {name}
      </TooltipContent>
    </Tooltip>
  )
}

export type BlastMeshNode = Node<ComponentNodeData, 'component'>

export function ComponentNode({ data }: NodeProps<BlastMeshNode>) {
  const {
    component,
    impact,
    nodeTags,
    problems,
    scheduledTagIds = [],
    mixedStyle,
    graphFields,
    isSelected,
    isPathHighlighted = false,
    dimmed,
    canEditGraph = false,
    isConnecting = false,
    onInspect,
    onAddFromNode,
    hasDowntimeInView,
    summaryHeadline,
    summarySubtext,
    externalRef,
  } = data

  const quickConnectHandles = canEditGraph ? (
    <>
      <Handle
        id="add-left"
        type="source"
        position={Position.Left}
        onClick={(e) => {
          e.stopPropagation()
          onAddFromNode?.(component.id, 'upstream')
        }}
        title="Click to add upstream node, or drag onto an existing node to connect"
        aria-label={`Add upstream node or connect to ${component.name}`}
        style={{
          top: '50%',
          left: '-11px',
          transform: 'translateY(-50%)',
        }}
        className={cn(
          '!z-20 !flex !h-[22px] !w-[22px] !cursor-pointer !items-center !justify-center !rounded-full !border !border-primary/50 !bg-card !text-primary shadow-sm transition-all hover:!scale-110 hover:!border-primary hover:!bg-primary hover:!text-primary-foreground',
          isSelected || isConnecting
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100',
        )}
      >
        <Plus className="pointer-events-none h-3 w-3" />
      </Handle>
      <Handle
        id="add-right"
        type="source"
        position={Position.Right}
        onClick={(e) => {
          e.stopPropagation()
          onAddFromNode?.(component.id, 'downstream')
        }}
        title="Click to add downstream node, or drag onto an existing node to connect"
        aria-label={`Add downstream node or connect from ${component.name}`}
        style={{
          top: '50%',
          right: '-11px',
          transform: 'translateY(-50%)',
        }}
        className={cn(
          '!z-20 !flex !h-[22px] !w-[22px] !cursor-pointer !items-center !justify-center !rounded-full !border !border-primary/50 !bg-card !text-primary shadow-sm transition-all hover:!scale-110 hover:!border-primary hover:!bg-primary hover:!text-primary-foreground',
          isSelected || isConnecting
            ? 'opacity-100'
            : 'opacity-0 group-hover:opacity-100',
        )}
      >
        <Plus className="pointer-events-none h-3 w-3" />
      </Handle>
    </>
  ) : null
  const scheduledSet = new Set(scheduledTagIds)
  const prioritizedTags = [...nodeTags].sort((a, b) => {
    const score = (t: TagItem) =>
      (t.alertLevel ? 8 : 0) +
      (t.computedRule?.flagAsAlert ? 4 : 0) +
      (scheduledSet.has(t.id) ? 3 : 0) +
      (t.computedRule ? 2 : 0)
    return score(b) - score(a)
  })
  const visibleTags = prioritizedTags.slice(0, 3)
  const hiddenTags = prioritizedTags.slice(3)

  const prioritizedFields = [...graphFields].sort(
    (a, b) => (b.isAlert ? 1 : 0) - (a.isAlert ? 1 : 0),
  )
  const visibleFields = prioritizedFields.slice(0, 2)
  const hiddenFields = prioritizedFields.slice(2)
  const style = SEVERITY_STYLES[impact.effectiveSeverity]

  const borderStyle = mixedStyle?.lineStyle ?? 'solid'
  const tagBorderWidth = mixedStyle?.lineWidth ?? null

  // Healthy / unaffected nodes: compact, muted grey pills that still reflect mixed node-tag border styles
  if (!hasDowntimeInView) {
    const compactWidth =
      borderStyle === 'double'
        ? Math.max(3, tagBorderWidth ?? 3)
        : (tagBorderWidth ?? 1)
    const worst = problems[0]
    const borderColor = worst ? problemColor(worst) : mixedStyle?.color
    return (
      <div
        className={cn(
          'group relative flex w-[184px] cursor-pointer items-center justify-between gap-2 rounded-lg border bg-muted/50 px-2.5 py-2 text-muted-foreground opacity-60 transition-all hover:opacity-95',
          (isPathHighlighted || worst) && !dimmed && 'bg-card text-card-foreground opacity-100 shadow-xs',
          isSelected &&
            'bg-card text-card-foreground opacity-100 ring-2 ring-primary ring-offset-2 ring-offset-background',
          isConnecting && 'hover:ring-2 hover:ring-primary/70 hover:ring-offset-1',
          dimmed && 'opacity-16 grayscale',
        )}
        style={{
          borderColor:
            !dimmed && borderColor
              ? `color-mix(in oklch, ${borderColor} ${worst ? 90 : 55}%, var(--border))`
              : undefined,
          borderWidth: `${compactWidth}px`,
          borderStyle,
        }}
      >
        {!dimmed && mixedStyle?.cssGradient && (
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
            <div
              className="absolute inset-x-0 top-0 h-[3px] opacity-65"
              style={{ background: mixedStyle.cssGradient }}
            />
          </div>
        )}

        {quickConnectHandles}

        <Handle
          id="left-target"
          type="target"
          position={Position.Left}
          style={{ top: '38%' }}
          className="!h-2 !w-2 !border-2 !border-background !bg-border"
        />
        <Handle
          id="left-source"
          type="source"
          position={Position.Left}
          style={{ top: '68%' }}
          className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
        />

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {nodeTags.some((t) => t.color) ? (
                <span className="flex shrink-0 items-center -space-x-1">
                  {nodeTags
                    .filter((t) => t.color)
                    .slice(0, 3)
                    .map((t) => (
                      <span
                        key={t.id}
                        className="h-2 w-2 rounded-full ring-1 ring-background"
                        style={{ backgroundColor: t.color! }}
                        title={t.name}
                      />
                    ))}
                </span>
              ) : (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
              )}
              <NodeName name={component.name} className="text-xs font-medium" />
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {(component.graphIds?.length ?? 0) > 1 && (
                <Waypoints
                  className="h-3 w-3 shrink-0 text-muted-foreground"
                  role="img"
                  aria-label="On several graphs"
                />
              )}
              {impact.isMonitored && (
                <Star
                  className="h-3 w-3 shrink-0 fill-current text-muted-foreground"
                  aria-label="Watched component"
                />
              )}
              {onInspect && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    onInspect(component.slug)
                  }}
                  title={`Open details for ${component.name}`}
                  aria-label={`Open details for ${component.name}`}
                  className={cn(
                    'nodrag nopan flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-all hover:bg-primary/15 hover:text-primary',
                    isSelected
                      ? 'bg-primary/10 text-primary opacity-100'
                      : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
                  )}
                >
                  <Search className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {problems.length > 0 && (
            <div className="mt-1.5">
              <ProblemBadges problems={problems} />
            </div>
          )}

          {/* The layout has room for two lines below the name. */}
          {visibleFields.length > 0 && problems.length < 2 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {visibleFields.map((gf) => (
                <span
                  key={gf.label}
                  className="max-w-[155px] truncate rounded bg-background/70 px-1 py-px text-[9px] text-muted-foreground"
                  title={`${gf.label}: ${gf.value}`}
                >
                  {gf.label}: <span className="font-medium text-foreground/85">{gf.value}</span>
                </span>
              ))}
              {hiddenFields.length > 0 && (
                <span
                  className="rounded bg-background/70 px-1 py-px text-[9px] text-muted-foreground"
                  title={hiddenFields
                    .map((f) => `${f.label}: ${f.value}`)
                    .join(' · ')}
                >
                  +{hiddenFields.length}
                </span>
              )}
            </div>
          )}
        </div>

        <Handle
          id="right-source"
          type="source"
          position={Position.Right}
          style={{ top: '38%' }}
          className="!h-2 !w-2 !border-2 !border-background !bg-border"
        />
        <Handle
          id="right-target"
          type="target"
          position={Position.Right}
          style={{ top: '68%' }}
          className="!h-1.5 !w-1.5 !border-0 !bg-transparent"
        />
      </div>
    )
  }

  // Affected nodes (active outage or planned downtime): prominent, rich detail card with mixed node tag style
  const shouldPulse =
    impact.hasActiveOutageImpact ||
    (impact.isMonitored && impact.hasPlannedDowntimeImpact)

  const pulseColor = impact.hasActiveOutageImpact
    ? SEVERITY_STYLES[
        impact.effectiveSeverity === 'outage' ? 'outage' : 'degraded'
      ].colorVar
    : 'var(--status-planned)'

  const cardBorderWidth =
    borderStyle === 'double'
      ? Math.max(4, tagBorderWidth ?? 4)
      : Math.max(2, tagBorderWidth ?? 2)

  // Mix tag color into border accent while keeping outage/planned severity unmistakable
  const cardBorderColor = dimmed
    ? undefined
    : mixedStyle?.color
      ? `color-mix(in oklch, ${style.colorVar} 68%, ${mixedStyle.color})`
      : style.colorVar

  const topAccent =
    !dimmed && mixedStyle
      ? mixedStyle.cssGradient ?? mixedStyle.color
      : null

  return (
    <div
      className={cn(
        'group relative w-[276px] cursor-pointer rounded-xl bg-card p-3.5 text-card-foreground transition-all',
        dimmed
          ? 'border-border/60 opacity-18 shadow-none grayscale'
          : 'opacity-100 shadow-md',
        isSelected &&
          'opacity-100 grayscale-0 ring-2 ring-primary ring-offset-2 ring-offset-background',
        isConnecting && 'hover:ring-2 hover:ring-primary/70 hover:ring-offset-1',
        shouldPulse && !dimmed && 'blastmesh-node-pulse',
      )}
      style={{
        borderColor: cardBorderColor,
        borderWidth: `${cardBorderWidth}px`,
        borderStyle: dimmed ? 'solid' : borderStyle,
        boxShadow: !dimmed
          ? `0 8px 24px -10px color-mix(in oklch, ${style.colorVar} 50%, transparent)`
          : undefined,
        ['--pulse-color' as string]: pulseColor,
      }}
    >
      {topAccent && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]">
          <div
            className="absolute inset-x-0 top-0 h-1"
            style={{ background: topAccent }}
          />
        </div>
      )}

      {quickConnectHandles}

      <Handle
        id="left-target"
        type="target"
        position={Position.Left}
        style={{ top: '38%' }}
        className="!h-2.5 !w-2.5 !border-2 !border-background !bg-foreground/75"
      />
      <Handle
        id="left-source"
        type="source"
        position={Position.Left}
        style={{ top: '72%' }}
        className="!h-2 !w-2 !border-0 !bg-transparent"
      />

      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <NodeName
            name={component.name}
            className="text-sm font-semibold leading-tight"
          />
          <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
            {component.team}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {(component.graphIds?.length ?? 0) > 1 && (
            <Waypoints
              className="h-3 w-3 shrink-0 text-muted-foreground"
              role="img"
              aria-label="On several graphs"
            />
          )}
          {impact.isMonitored && (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                color: 'var(--status-monitored)',
                backgroundColor:
                  'color-mix(in oklch, var(--status-monitored) 16%, transparent)',
              }}
              title="Monitored by you"
            >
              <Star className="h-3 w-3 fill-current" />
              <span>Watched</span>
            </span>
          )}
          {onInspect && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onInspect(component.slug)
              }}
              title={`Open details for ${component.name}`}
              aria-label={`Open details for ${component.name}`}
              className={cn(
                'nodrag nopan flex h-6 w-6 items-center justify-center rounded-md border border-transparent text-muted-foreground transition-all hover:border-border hover:bg-accent hover:text-foreground',
                isSelected
                  ? 'border-primary/30 bg-primary/10 text-primary opacity-100'
                  : 'opacity-70 group-hover:opacity-100 focus-visible:opacity-100',
              )}
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium"
          style={{
            color: style.colorVar,
            backgroundColor: style.bgVar,
          }}
        >
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: style.colorVar }}
          />
          {style.label}
        </span>

        {(impact.directEvents.some((e) => e.kind === 'outage') ||
          (impact.isProbeDown &&
            !impact.propagatedImpacts.some((i) => i.severity === 'outage'))) && (
          <span
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
            style={{
              color: 'var(--status-outage)',
              backgroundColor: 'var(--status-outage-bg)',
            }}
          >
            <Flame className="h-3 w-3" />
            Source
          </span>
        )}

        {impact.hasPlannedDowntimeImpact &&
          impact.effectiveSeverity !== 'planned' && (
            <span
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
              style={{
                color: 'var(--status-planned)',
                backgroundColor: 'var(--status-planned-bg)',
              }}
            >
              <CalendarClock className="h-3 w-3" />
              Planned
            </span>
          )}

        {externalRef && (
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
            {externalRef}
          </span>
        )}
      </div>

      {(visibleTags.length > 0 || visibleFields.length > 0) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          {visibleTags.map((tag) => (
            <span
              key={tag.id}
              className="inline-flex items-center gap-1 rounded px-1.5 py-px text-[10px] font-medium"
              style={{
                color: tag.color ?? 'var(--muted-foreground)',
                backgroundColor: tag.color
                  ? `color-mix(in oklch, ${tag.color} 12%, transparent)`
                  : 'var(--muted)',
              }}
            >
              {scheduledSet.has(tag.id) ? (
                <CalendarClock className="h-2.5 w-2.5 shrink-0" />
              ) : tag.computedRule ? (
                <Sparkles className="h-2.5 w-2.5 shrink-0" />
              ) : tag.color ? (
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: tag.color }}
                />
              ) : null}
              {tag.name}
            </span>
          ))}
          {hiddenTags.length > 0 && (
            <span
              className="rounded bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground"
              title={`More tags: ${hiddenTags.map((t) => t.name).join(', ')}`}
            >
              +{hiddenTags.length}
            </span>
          )}
          {visibleFields.map((gf) => (
            <span
              key={gf.label}
              className="rounded px-1.5 py-px text-[10px]"
              style={
                gf.isAlert
                  ? {
                      color: 'var(--status-outage)',
                      backgroundColor: 'var(--status-outage-bg)',
                    }
                  : {
                      color: 'var(--muted-foreground)',
                      backgroundColor: 'var(--muted)',
                    }
              }
            >
              {gf.label}:{' '}
              <span
                className="font-semibold"
                style={{
                  color: gf.isAlert
                    ? 'var(--status-outage)'
                    : 'var(--foreground)',
                }}
              >
                {gf.value}
              </span>
            </span>
          ))}
          {hiddenFields.length > 0 && (
            <span
              className="rounded bg-muted px-1.5 py-px text-[10px] text-muted-foreground"
              title={hiddenFields
                .map((f) => `${f.label}: ${f.value}`)
                .join(' · ')}
            >
              +{hiddenFields.length} fields
            </span>
          )}
        </div>
      )}

      {summaryHeadline && (
        <div className="mt-2 border-t border-border/70 pt-2">
          <div className="line-clamp-1 text-xs font-medium text-foreground">
            {summaryHeadline}
          </div>
          {summarySubtext && (
            <div className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
              {summarySubtext}
            </div>
          )}
        </div>
      )}

      <Handle
        id="right-source"
        type="source"
        position={Position.Right}
        style={{ top: '38%' }}
        className="!h-2.5 !w-2.5 !border-2 !border-background !bg-foreground/75"
      />
      <Handle
        id="right-target"
        type="target"
        position={Position.Right}
        style={{ top: '72%' }}
        className="!h-2 !w-2 !border-0 !bg-transparent"
      />
    </div>
  )
}
