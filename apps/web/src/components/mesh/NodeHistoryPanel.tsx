import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  BarChart3,
  History,
  List,
  RefreshCw,
  Tag,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { groupFieldsByPrefix, parseFieldKey } from '@/domain/field-groups'
import {
  buildNodeHistoryVisuals,
  type NumericPropertyTrack,
  type TagHistoryTrack,
  type TextPropertyTrack,
  type UptimeBeat,
} from '@/domain/history-timeline'
import type {
  ComponentHistoryEntry,
  ComponentHistoryKind,
  ComponentItem,
  CustomFieldDef,
  TagItem,
} from '@/domain/schema'
import { getComponentHistoryFn } from '@/server/functions'

type HistoryViewMode = 'visuals' | 'log'
type HistoryLogFilter = 'all' | 'tags' | 'fields'

const KIND_LABELS: Record<ComponentHistoryKind, string> = {
  created: 'Created',
  tags: 'Tags',
  fields: 'Properties',
  probe: 'Probe',
  import: 'JSON Import',
}

const HA_STATE_PALETTE = [
  '#2563eb', // blue
  '#16a34a', // green
  '#7c3aed', // violet
  '#0891b2', // cyan
  '#d97706', // amber
  '#db2777', // pink
  '#0d9488', // teal
  '#ea580c', // orange
] as const

function colorForStateValue(key: string, value: string): string {
  if (value === '(unset)') return 'var(--muted)'
  const lower = value.toLowerCase()
  if (key.includes('error')) return '#dc2626'
  if (lower === 'yes' || lower === 'true' || lower === 'ok' || lower === 'up') {
    return '#16a34a'
  }
  if (lower === 'no' || lower === 'false' || lower === 'down') {
    return '#dc2626'
  }
  if (lower === 'http' || lower === 'https') return '#2563eb'
  if (lower === 'icmp' || lower === 'ping') return '#0891b2'
  if (lower === 'tcp') return '#7c3aed'

  let hash = 0
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0
  }
  return HA_STATE_PALETTE[hash % HA_STATE_PALETTE.length]!
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

function formatDuration(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min}m ${sec % 60}s`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ${min % 60}m`
  const days = Math.floor(hr / 24)
  return `${days}d ${hr % 24}h`
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return iso
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (diffSec < 10) return 'just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.round(diffHr / 24)
  return `${diffDays}d ago`
}

function UptimeKumaTrackCard({
  track,
  tagColor,
  tagName,
}: {
  readonly track: TagHistoryTrack
  readonly tagColor: string | null
  readonly tagName: string
}) {
  const [hovered, setHovered] = useState<UptimeBeat | null>(null)

  function pillColor(beat: UptimeBeat): string {
    if (track.kind === 'probe-status') {
      if (beat.status === 'up') return '#16a34a'
      if (beat.status === 'degraded') return '#f59e0b'
      if (beat.status === 'down') return '#ef4444'
      return 'var(--muted)'
    }
    return beat.active ? (tagColor ?? '#2563eb') : 'var(--muted)'
  }

  const pctBadgeStyle =
    track.kind === 'probe-status'
      ? track.uptimePct >= 99
        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
        : track.uptimePct >= 90
          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
          : 'bg-destructive/15 text-destructive border-destructive/30'
      : 'bg-muted text-muted-foreground border-border'

  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 font-medium">
          {tagColor && (
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: tagColor }}
            />
          )}
          <span>{tagName}</span>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${pctBadgeStyle}`}
        >
          {track.uptimePct.toFixed(1)}%
        </span>
      </div>

      {/* Uptime Kuma vertical heartbeat pills */}
      <div
        className="flex h-6 w-full items-stretch gap-[3px]"
        onMouseLeave={() => setHovered(null)}
      >
        {track.beats.map((beat) => (
          <button
            key={beat.id}
            type="button"
            aria-label={`${tagName}: ${beat.label} (${formatClock(beat.startMs)} - ${formatClock(beat.endMs)})`}
            onMouseEnter={() => setHovered(beat)}
            onFocus={() => setHovered(beat)}
            className="flex-1 rounded-[3px] transition-transform duration-100 hover:scale-y-115 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
            style={{
              backgroundColor: pillColor(beat),
              opacity:
                beat.status === 'unknown' && !beat.active ? 0.45 : 0.92,
            }}
          />
        ))}
      </div>

      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        {hovered ? (
          <span className="truncate font-medium text-foreground">
            {hovered.label} · {formatClock(hovered.startMs)} →{' '}
            {formatClock(hovered.endMs)}
          </span>
        ) : (
          <>
            <span>
              {track.beats[0] ? formatClock(track.beats[0].startMs) : ''}
            </span>
            <span>now</span>
          </>
        )}
      </div>
    </div>
  )
}

function NumericChartCard({
  track,
  rangeStartMs,
  rangeEndMs,
}: {
  readonly track: NumericPropertyTrack
  readonly rangeStartMs: number
  readonly rangeEndMs: number
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const width = 360
  const height = 104
  const padX = 10
  const padTop = 12
  const padBottom = 14
  const innerW = width - padX * 2
  const innerH = height - padTop - padBottom

  const spanMs = Math.max(1, rangeEndMs - rangeStartMs)
  const valMin = track.min === track.max ? Math.max(0, track.min - 1) : track.min
  const valMax = track.min === track.max ? track.max + 1 : track.max
  const valSpan = Math.max(0.001, valMax - valMin)

  const coords = track.points.map((pt) => {
    const x = padX + ((pt.ts - rangeStartMs) / spanMs) * innerW
    const y = padTop + innerH - ((pt.value - valMin) / valSpan) * innerH
    return { x, y, pt }
  })

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ')

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${(padTop + innerH).toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${(padTop + innerH).toFixed(1)} Z`
      : ''

  const gradId = `num-grad-${track.key.replace(/[^a-z0-9]/gi, '_')}`
  const parsed = parseFieldKey(track.key)
  const activePoint = hoverIdx !== null ? coords[hoverIdx] : null

  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0">
          <span className="font-medium text-foreground">{track.label}</span>
          {parsed.group && (
            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
              {parsed.group}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
          <span>min {track.min}</span>
          <span>avg {track.avg}</span>
          <span>max {track.max}</span>
          <Badge variant="secondary" className="font-mono text-[10px]">
            {track.latest}
          </Badge>
        </div>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-28 w-full overflow-visible"
        role="img"
        aria-label={`${track.label} history chart`}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2563eb" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal guide lines */}
        {[0, 0.5, 1].map((frac) => {
          const y = padTop + innerH * frac
          return (
            <line
              key={frac}
              x1={padX}
              x2={width - padX}
              y1={y}
              y2={y}
              stroke="currentColor"
              strokeOpacity="0.12"
              strokeDasharray="3 3"
            />
          )
        })}

        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
        {linePath && (
          <path
            d={linePath}
            fill="none"
            stroke="#2563eb"
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        )}

        {coords.map((c, idx) => (
          <g key={idx}>
            <circle
              cx={c.x}
              cy={c.y}
              r={hoverIdx === idx ? 4.5 : coords.length <= 24 ? 2.5 : 1.5}
              fill="#2563eb"
              stroke="var(--card)"
              strokeWidth="1.5"
            />
            <circle
              cx={c.x}
              cy={c.y}
              r={10}
              fill="transparent"
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          </g>
        ))}
      </svg>

      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        {activePoint ? (
          <span className="font-mono font-medium text-foreground">
            {activePoint.pt.value} @ {formatClock(activePoint.pt.ts)}
          </span>
        ) : (
          <>
            <span>{formatClock(rangeStartMs)}</span>
            <span>now</span>
          </>
        )}
      </div>
    </div>
  )
}

function HaStateBarCard({
  track,
  rangeStartMs,
}: {
  readonly track: TextPropertyTrack
  readonly rangeStartMs: number
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const parsed = parseFieldKey(track.key)

  const distinctValues = Array.from(
    new Set(track.segments.map((s) => s.value)),
  )
  const activeSeg =
    hoveredIdx !== null ? track.segments[hoveredIdx] ?? null : null

  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0">
          <span className="font-medium text-foreground">{track.label}</span>
          {parsed.group && (
            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
              {parsed.group}
            </span>
          )}
        </div>
        <span
          className="max-w-44 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-foreground"
          title={track.latest}
        >
          {track.latest}
        </span>
      </div>

      {/* Home Assistant horizontal segmented state timeline bar */}
      <div
        className="flex h-7 w-full overflow-hidden rounded-md border bg-muted/40"
        onMouseLeave={() => setHoveredIdx(null)}
      >
        {track.segments.map((seg, idx) => {
          const bg = colorForStateValue(track.key, seg.value)
          const isUnset = seg.value === '(unset)'
          const showLabel = seg.pct >= 14
          return (
            <button
              key={`${seg.startMs}-${idx}`}
              type="button"
              onMouseEnter={() => setHoveredIdx(idx)}
              onFocus={() => setHoveredIdx(idx)}
              aria-label={`${track.label}: ${seg.value} (${formatClock(seg.startMs)} to ${formatClock(seg.endMs)})`}
              className="flex h-full min-w-[3px] items-center justify-center overflow-hidden border-r border-background/40 px-1.5 text-[10px] font-medium last:border-r-0 transition-opacity hover:opacity-100 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              style={{
                width: `${Math.max(0.5, seg.pct)}%`,
                backgroundColor: bg,
                color: isUnset ? 'var(--muted-foreground)' : '#ffffff',
                opacity: hoveredIdx === null || hoveredIdx === idx ? 0.92 : 0.65,
              }}
            >
              {showLabel && (
                <span className="truncate leading-none">{seg.value}</span>
              )}
            </button>
          )
        })}
      </div>

      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        {activeSeg ? (
          <span className="truncate font-medium text-foreground">
            {activeSeg.value} · {formatClock(activeSeg.startMs)} →{' '}
            {formatClock(activeSeg.endMs)} ({formatDuration(activeSeg.durationMs)})
          </span>
        ) : (
          <>
            <span>{formatClock(rangeStartMs)}</span>
            <span>now</span>
          </>
        )}
      </div>

      {distinctValues.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10px] text-muted-foreground">
          {distinctValues.slice(0, 6).map((val) => (
            <span
              key={val}
              className="inline-flex max-w-40 items-center gap-1 truncate"
              title={val}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-xs"
                style={{ backgroundColor: colorForStateValue(track.key, val) }}
              />
              <span className="truncate">{val}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

interface NodeHistoryPanelProps {
  readonly component: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly refreshToken: number
}

export function NodeHistoryPanel({
  component,
  tags,
  fieldDefs,
  refreshToken,
}: NodeHistoryPanelProps) {
  const [entries, setEntries] = useState<ReadonlyArray<ComponentHistoryEntry>>(
    [],
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<HistoryViewMode>('visuals')
  const [logFilter, setLogFilter] = useState<HistoryLogFilter>('all')
  const [manualReload, setManualReload] = useState(0)

  const nodeTags = useMemo(
    () => tags.filter((t) => t.scope === 'node'),
    [tags],
  )
  const tagBySlug = useMemo(
    () => new Map(nodeTags.map((t) => [t.slug, t])),
    [nodeTags],
  )
  const tagSlugById = useMemo(
    () => new Map(nodeTags.map((t) => [t.id, t.slug])),
    [nodeTags],
  )

  const currentTagSlugs = useMemo(
    () =>
      component.tagIds
        .map((id) => tagSlugById.get(id))
        .filter((s): s is string => Boolean(s)),
    [component.tagIds, tagSlugById],
  )

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    getComponentHistoryFn({ data: { componentId: component.id, limit: 200 } })
      .then((rows) => {
        if (!cancelled) setEntries(rows)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load node history.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [component.id, refreshToken, manualReload])

  const visuals = useMemo(
    () =>
      buildNodeHistoryVisuals({
        entries,
        currentTagSlugs,
        currentCustomFields: component.customFields,
        fieldDefs,
      }),
    [entries, currentTagSlugs, component.customFields, fieldDefs],
  )

  const tagEntriesCount = useMemo(
    () =>
      entries.filter(
        (e) => e.tagsAdded.length > 0 || e.tagsRemoved.length > 0,
      ).length,
    [entries],
  )
  const fieldEntriesCount = useMemo(
    () => entries.filter((e) => e.fieldChanges.length > 0).length,
    [entries],
  )

  const filteredLog = useMemo(() => {
    if (logFilter === 'tags') {
      return entries.filter(
        (e) => e.tagsAdded.length > 0 || e.tagsRemoved.length > 0,
      )
    }
    if (logFilter === 'fields') {
      return entries.filter((e) => e.fieldChanges.length > 0)
    }
    return entries
  }, [entries, logFilter])

  const segItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          value={viewMode}
          onValueChange={(v) => {
            if (v === 'visuals' || v === 'log') setViewMode(v)
          }}
          aria-label="History view mode"
        >
          <ToggleGroupItem value="visuals" className={`gap-1.5 ${segItemClass}`}>
            <BarChart3 className="h-3.5 w-3.5" />
            Timelines
          </ToggleGroupItem>
          <ToggleGroupItem value="log" className={`gap-1.5 ${segItemClass}`}>
            <List className="h-3.5 w-3.5" />
            Audit Log ({entries.length})
          </ToggleGroupItem>
        </ToggleGroup>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          disabled={loading}
          onClick={() => setManualReload((n) => n + 1)}
        >
          <RefreshCw
            className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
          />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="space-y-2.5">
          <Skeleton className="h-20 rounded-lg" />
          <Skeleton className="h-28 rounded-lg" />
          <Skeleton className="h-20 rounded-lg" />
        </div>
      ) : viewMode === 'visuals' ? (
        <div className="space-y-4">
          {/* 1. Uptime Kuma Tag Heartbeats */}
          {visuals.tagTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <Tag className="h-3.5 w-3.5" />
                Tags Heartbeat
              </div>
              <div className="space-y-2">
                {visuals.tagTracks.map((track) => {
                  const tag = track.tagSlug
                    ? tagBySlug.get(track.tagSlug)
                    : undefined
                  return (
                    <UptimeKumaTrackCard
                      key={track.id}
                      track={track}
                      tagColor={tag?.color ?? null}
                      tagName={
                        track.kind === 'probe-status'
                          ? 'Probe Status'
                          : (tag?.name ?? track.title)
                      }
                    />
                  )
                })}
              </div>
            </div>
          )}

          {/* 2. Numeric Property Charts */}
          {visuals.numericTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <Activity className="h-3.5 w-3.5" />
                Numeric Properties
              </div>
              <div className="space-y-2">
                {visuals.numericTracks.map((track) => (
                  <NumericChartCard
                    key={track.key}
                    track={track}
                    rangeStartMs={visuals.rangeStartMs}
                    rangeEndMs={visuals.rangeEndMs}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 3. Home Assistant Horizontal State Timeline Bars */}
          {visuals.textTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <History className="h-3.5 w-3.5" />
                Text &amp; State Timeline
              </div>
              <div className="space-y-2">
                {visuals.textTracks.map((track) => (
                  <HaStateBarCard
                    key={track.key}
                    track={track}
                    rangeStartMs={visuals.rangeStartMs}
                  />
                ))}
              </div>
            </div>
          )}

          {visuals.tagTracks.length === 0 &&
            visuals.numericTracks.length === 0 &&
            visuals.textTracks.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                <History className="h-5 w-5 opacity-60" />
                <p className="font-medium text-foreground">
                  No history recorded yet
                </p>
                <p>
                  Tags, numeric metrics, and property state changes will plot
                  here automatically.
                </p>
              </div>
            )}
        </div>
      ) : (
        <div className="space-y-3">
          <ToggleGroup
            type="single"
            variant="outline"
            value={logFilter}
            onValueChange={(v) => {
              if (v) setLogFilter(v as HistoryLogFilter)
            }}
            aria-label="Filter audit log"
          >
            <ToggleGroupItem value="all" className={segItemClass}>
              All ({entries.length})
            </ToggleGroupItem>
            <ToggleGroupItem value="tags" className={segItemClass}>
              Tags ({tagEntriesCount})
            </ToggleGroupItem>
            <ToggleGroupItem value="fields" className={segItemClass}>
              Properties ({fieldEntriesCount})
            </ToggleGroupItem>
          </ToggleGroup>

          {filteredLog.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
              <History className="h-5 w-5 opacity-60" />
              <p className="font-medium text-foreground">
                No audit entries matching filter
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredLog.map((entry) => {
                const hasTagDiff =
                  entry.tagsAdded.length > 0 || entry.tagsRemoved.length > 0
                const hasFieldDiff = entry.fieldChanges.length > 0
                const groupedFields = hasFieldDiff
                  ? groupFieldsByPrefix(entry.fieldChanges)
                  : []

                return (
                  <div
                    key={entry.id}
                    className="space-y-2 rounded-lg border bg-card p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Badge variant="secondary" className="text-[10px]">
                          {KIND_LABELS[entry.kind]}
                        </Badge>
                        <span className="font-medium text-foreground">
                          {entry.actor}
                        </span>
                      </div>
                      <span
                        className="text-[11px] text-muted-foreground"
                        title={new Date(entry.createdAt).toLocaleString()}
                      >
                        {formatRelativeTime(entry.createdAt)} ·{' '}
                        {new Date(entry.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>

                    {hasTagDiff && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {entry.tagsAdded.map((slug) => {
                          const tag = tagBySlug.get(slug)
                          return (
                            <span
                              key={`+${slug}`}
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                            >
                              <span>+</span>
                              {tag?.color && (
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: tag.color }}
                                />
                              )}
                              {tag?.name ?? slug}
                            </span>
                          )
                        })}
                        {entry.tagsRemoved.map((slug) => {
                          const tag = tagBySlug.get(slug)
                          return (
                            <span
                              key={`-${slug}`}
                              className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive line-through"
                            >
                              <span>−</span>
                              {tag?.name ?? slug}
                            </span>
                          )
                        })}
                      </div>
                    )}

                    {hasFieldDiff && (
                      <div className="space-y-1.5">
                        {groupedFields.map((grp) => (
                          <div
                            key={grp.title}
                            className="space-y-1 rounded-md bg-muted/40 px-2.5 py-1.5"
                          >
                            {(groupedFields.length > 1 ||
                              grp.group !== null) && (
                              <div className="font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                                {grp.title}
                              </div>
                            )}
                            {grp.items.map((ch) => {
                              const leaf = parseFieldKey(ch.key).leaf
                              return (
                                <div
                                  key={ch.key}
                                  className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[11px]"
                                >
                                  <span
                                    className="text-muted-foreground"
                                    title={ch.key}
                                  >
                                    {leaf}
                                  </span>
                                  <span className="break-all text-right">
                                    {ch.before === null ? (
                                      <span className="text-emerald-700 dark:text-emerald-300">
                                        + {String(ch.after)}
                                      </span>
                                    ) : ch.after === null ? (
                                      <span className="text-destructive line-through">
                                        {String(ch.before)}
                                      </span>
                                    ) : (
                                      <span>
                                        <span className="text-muted-foreground line-through">
                                          {String(ch.before)}
                                        </span>{' '}
                                        <span className="text-muted-foreground">
                                          →
                                        </span>{' '}
                                        <span className="font-medium text-foreground">
                                          {String(ch.after)}
                                        </span>
                                      </span>
                                    )}
                                  </span>
                                </div>
                              )
                            })}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
