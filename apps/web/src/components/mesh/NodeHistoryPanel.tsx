import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  BarChart3,
  CalendarRange,
  History,
  List,
  RefreshCw,
  Tag,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { groupFieldsByPrefix, parseFieldKey } from '@/domain/field-groups'
import {
  HISTORY_RANGE_PRESETS,
  buildNodeHistoryVisuals,
  resolveHistoryRange,
  type HistoryRangePreset,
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
import { cn } from '@/lib/utils'
import { getComponentHistoryFn } from '@/server/functions'

type HistoryViewMode = 'visuals' | 'log'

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

function formatAxisStamp(ms: number, spanMs: number): string {
  const d = new Date(ms)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay && spanMs < 24 * 60 * 60 * 1000) {
    return d.toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: spanMs < 2 * 60 * 60 * 1000 ? '2-digit' : undefined,
    })
  }
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function toLocalDateTimeInput(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function parseLocalDateTimeInput(val: string): number | null {
  if (!val) return null
  const ms = Date.parse(val)
  return Number.isFinite(ms) ? ms : null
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
  rangeStartMs,
  rangeEndMs,
  isLiveEnd,
}: {
  readonly track: TagHistoryTrack
  readonly rangeStartMs: number
  readonly rangeEndMs: number
  readonly isLiveEnd: boolean
}) {
  const [hovered, setHovered] = useState<UptimeBeat | null>(null)
  const spanMs = Math.max(1, rangeEndMs - rangeStartMs)

  const sortedMembers =
    track.kind === 'group'
      ? [...track.members].sort((a, b) => b.activePct - a.activePct)
      : track.members

  return (
    <div className="space-y-1.5 rounded-lg border bg-card p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5 font-medium">
          {track.kind === 'tag' && track.members[0] ? (
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: track.members[0].color }}
            />
          ) : (
            <span className="flex shrink-0 items-center -space-x-1">
              {sortedMembers.slice(0, 3).map((m) => (
                <span
                  key={m.slug}
                  className="h-2 w-2 rounded-full ring-1 ring-card"
                  style={{ backgroundColor: m.color }}
                />
              ))}
            </span>
          )}
          <span
            className={
              track.kind === 'group'
                ? 'truncate font-mono text-[11px]'
                : 'truncate'
            }
          >
            {track.title}
          </span>
          {track.hasOverlap && (
            <span
              className="rounded bg-amber-500/15 px-1.5 py-px text-[9px] font-medium text-amber-700 dark:text-amber-300"
              title="Two or more tags from this group were active at the same time"
            >
              multi-tag
            </span>
          )}
        </div>

        {track.kind === 'tag' ? (
          <span className="rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[10px] font-semibold text-muted-foreground">
            {track.activePct.toFixed(1)}%
          </span>
        ) : (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {sortedMembers.map((m) => (
              <span
                key={m.slug}
                title={`${m.name} (${m.slug}) · ${m.activePct.toFixed(1)}% (${formatDuration(m.durationMs)})`}
                className="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  color: m.color,
                  borderColor: `color-mix(in oklch, ${m.color} 35%, transparent)`,
                  backgroundColor: `color-mix(in oklch, ${m.color} 12%, transparent)`,
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: m.color }}
                />
                <span>{m.leaf}</span>
                <span className="font-mono font-semibold">
                  {m.activePct.toFixed(1)}%
                </span>
              </span>
            ))}
            {track.nonePct >= 0.1 && (
              <span
                title={`No tag in "${track.title}" active`}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] text-muted-foreground"
              >
                <span>none</span>
                <span className="font-mono font-semibold">
                  {track.nonePct.toFixed(1)}%
                </span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Uptime Kuma vertical heartbeat pills; splits into stacked color bands when 2+ tags share a slot */}
      <div
        className="flex h-6 w-full items-stretch gap-[3px]"
        onMouseLeave={() => setHovered(null)}
      >
        {track.beats.map((beat) => {
          const count = beat.activeTags.length
          return (
            <button
              key={beat.id}
              type="button"
              aria-label={`${track.title}: ${beat.label} (${formatAxisStamp(beat.startMs, spanMs)} - ${formatAxisStamp(beat.endMs, spanMs)})`}
              onMouseEnter={() => setHovered(beat)}
              onFocus={() => setHovered(beat)}
              className="flex flex-1 flex-col gap-[1px] overflow-hidden rounded-[3px] transition-transform duration-100 hover:scale-y-115 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              style={{
                backgroundColor:
                  count === 0
                    ? 'var(--muted)'
                    : count > 1
                      ? 'var(--card)'
                      : beat.activeTags[0]!.color,
                opacity: count === 0 ? 0.42 : 0.94,
              }}
            >
              {count > 1 &&
                beat.activeTags.map((t) => (
                  <span
                    key={t.slug}
                    className="w-full flex-1"
                    style={{ backgroundColor: t.color }}
                  />
                ))}
            </button>
          )
        })}
      </div>

      <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
        {hovered ? (
          <span className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-foreground">
            {hovered.activeTags.length === 0 ? (
              <span className="text-muted-foreground">{hovered.label}</span>
            ) : (
              hovered.activeTags.map((t, idx) => (
                <span
                  key={t.slug}
                  className="inline-flex items-center gap-1"
                >
                  {idx > 0 && (
                    <span className="text-muted-foreground">
                      {hovered.hasSimultaneous ? '+' : '→'}
                    </span>
                  )}
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: t.color }}
                  />
                  <span>{t.name}</span>
                </span>
              ))
            )}
            <span className="font-normal text-muted-foreground">
              · {formatAxisStamp(hovered.startMs, spanMs)} →{' '}
              {formatAxisStamp(hovered.endMs, spanMs)}
            </span>
          </span>
        ) : (
          <>
            <span>{formatAxisStamp(rangeStartMs, spanMs)}</span>
            <span>
              {isLiveEnd ? 'now' : formatAxisStamp(rangeEndMs, spanMs)}
            </span>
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
  isLiveEnd,
}: {
  readonly track: NumericPropertyTrack
  readonly rangeStartMs: number
  readonly rangeEndMs: number
  readonly isLiveEnd: boolean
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
            {activePoint.pt.value} @ {formatAxisStamp(activePoint.pt.ts, spanMs)}
          </span>
        ) : (
          <>
            <span>{formatAxisStamp(rangeStartMs, spanMs)}</span>
            <span>
              {isLiveEnd ? 'now' : formatAxisStamp(rangeEndMs, spanMs)}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

function HaStateBarCard({
  track,
  rangeStartMs,
  rangeEndMs,
  isLiveEnd,
}: {
  readonly track: TextPropertyTrack
  readonly rangeStartMs: number
  readonly rangeEndMs: number
  readonly isLiveEnd: boolean
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const parsed = parseFieldKey(track.key)
  const spanMs = Math.max(1, rangeEndMs - rangeStartMs)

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
              aria-label={`${track.label}: ${seg.value} (${formatAxisStamp(seg.startMs, spanMs)} to ${formatAxisStamp(seg.endMs, spanMs)})`}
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
            {activeSeg.value} · {formatAxisStamp(activeSeg.startMs, spanMs)} →{' '}
            {formatAxisStamp(activeSeg.endMs, spanMs)} (
            {formatDuration(activeSeg.durationMs)})
          </span>
        ) : (
          <>
            <span>{formatAxisStamp(rangeStartMs, spanMs)}</span>
            <span>
              {isLiveEnd ? 'now' : formatAxisStamp(rangeEndMs, spanMs)}
            </span>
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
  const [activeSubTab, setActiveSubTab] = useState<string>('tags')
  const [rangePreset, setRangePreset] = useState<HistoryRangePreset>('all')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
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
    getComponentHistoryFn({ data: { componentId: component.id, limit: 500 } })
      .then((rows) => {
        if (!cancelled) {
          setEntries(rows)
          setNowMs(Date.now())
        }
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

  const customFromMs = useMemo(
    () => parseLocalDateTimeInput(customFrom),
    [customFrom],
  )
  const customToMs = useMemo(
    () => parseLocalDateTimeInput(customTo),
    [customTo],
  )
  const hasInvertedCustomRange =
    rangePreset === 'custom' &&
    customFromMs !== null &&
    customToMs !== null &&
    customToMs <= customFromMs

  const resolvedRange = useMemo(
    () => resolveHistoryRange(rangePreset, nowMs, customFromMs, customToMs),
    [rangePreset, nowMs, customFromMs, customToMs],
  )

  const visuals = useMemo(
    () =>
      buildNodeHistoryVisuals({
        entries,
        currentTagSlugs,
        currentCustomFields: component.customFields,
        fieldDefs,
        tags: nodeTags,
        nowMs,
        windowStartMs: resolvedRange.startMs,
        windowEndMs: resolvedRange.endMs,
      }),
    [
      entries,
      currentTagSlugs,
      component.customFields,
      fieldDefs,
      nodeTags,
      nowMs,
      resolvedRange.startMs,
      resolvedRange.endMs,
    ],
  )

  const isLiveEnd =
    rangePreset !== 'custom' &&
    rangePreset !== 'yesterday' &&
    rangePreset !== 'last_month'

  function selectPreset(next: Exclude<HistoryRangePreset, 'custom'>) {
    const freshNow = Date.now()
    setNowMs(freshNow)
    setRangePreset(next)
    if (next === 'all') {
      setCustomFrom('')
      setCustomTo('')
    } else {
      const r = resolveHistoryRange(next, freshNow)
      setCustomFrom(r.startMs !== null ? toLocalDateTimeInput(r.startMs) : '')
      setCustomTo(r.endMs !== null ? toLocalDateTimeInput(r.endMs) : '')
    }
  }

  function handleCustomFromChange(val: string) {
    setCustomFrom(val)
    if (!customTo) {
      setCustomTo(toLocalDateTimeInput(visuals.rangeEndMs))
    }
    setRangePreset('custom')
  }

  function handleCustomToChange(val: string) {
    setCustomTo(val)
    if (!customFrom) {
      setCustomFrom(toLocalDateTimeInput(visuals.rangeStartMs))
    }
    setRangePreset('custom')
  }

  const windowedEntries = useMemo(() => {
    if (resolvedRange.startMs === null && resolvedRange.endMs === null) {
      return entries
    }
    return entries.filter((e) => {
      const ts = Date.parse(e.createdAt)
      if (Number.isNaN(ts)) return false
      if (resolvedRange.startMs !== null && ts < resolvedRange.startMs) {
        return false
      }
      if (resolvedRange.endMs !== null && ts > resolvedRange.endMs) {
        return false
      }
      return true
    })
  }, [entries, resolvedRange.startMs, resolvedRange.endMs])

  const historyGroups = useMemo(() => {
    const keySet = new Set<string>()
    for (const t of visuals.numericTracks) keySet.add(t.key)
    for (const t of visuals.textTracks) keySet.add(t.key)
    for (const e of windowedEntries) {
      for (const ch of e.fieldChanges) {
        if (ch.key === 'probe_checked_at' || ch.key.endsWith('.checked_at')) {
          continue
        }
        keySet.add(ch.key)
      }
    }
    const grouped = groupFieldsByPrefix(
      Array.from(keySet).map((key) => ({ key })),
    )
    return grouped.map((grp) => {
      const grpKeys = new Set(grp.items.map((i) => i.key))
      const numericTracks = visuals.numericTracks.filter((t) =>
        grpKeys.has(t.key),
      )
      const textTracks = visuals.textTracks.filter((t) => grpKeys.has(t.key))
      const logEntries = windowedEntries.filter((e) =>
        e.fieldChanges.some((ch) => grpKeys.has(ch.key)),
      )
      return {
        title: grp.title,
        tabKey: `grp:${grp.title}`,
        keys: grpKeys,
        numericTracks,
        textTracks,
        trackCount: numericTracks.length + textTracks.length,
        logEntries,
      }
    })
  }, [visuals.numericTracks, visuals.textTracks, windowedEntries])

  const tagEntries = useMemo(
    () =>
      windowedEntries.filter(
        (e) => e.tagsAdded.length > 0 || e.tagsRemoved.length > 0,
      ),
    [windowedEntries],
  )

  const totalTrackCount =
    visuals.tagTracks.length +
    visuals.numericTracks.length +
    visuals.textTracks.length

  const validTabKeys = useMemo(
    () => new Set(['tags', 'all', ...historyGroups.map((g) => g.tabKey)]),
    [historyGroups],
  )
  const effectiveSubTab = validTabKeys.has(activeSubTab)
    ? activeSubTab
    : visuals.tagTracks.length > 0 || tagEntries.length > 0
      ? 'tags'
      : (historyGroups[0]?.tabKey ?? 'all')

  const activeGroup = useMemo(
    () => historyGroups.find((g) => g.tabKey === effectiveSubTab) ?? null,
    [historyGroups, effectiveSubTab],
  )

  const visibleTagTracks =
    effectiveSubTab === 'tags' || effectiveSubTab === 'all'
      ? visuals.tagTracks
      : []
  const visibleNumericTracks =
    effectiveSubTab === 'all'
      ? visuals.numericTracks
      : activeGroup
        ? activeGroup.numericTracks
        : []
  const visibleTextTracks =
    effectiveSubTab === 'all'
      ? visuals.textTracks
      : activeGroup
        ? activeGroup.textTracks
        : []

  const filteredLog = useMemo(() => {
    if (effectiveSubTab === 'tags') return tagEntries
    if (activeGroup) return activeGroup.logEntries
    return windowedEntries
  }, [effectiveSubTab, tagEntries, activeGroup, windowedEntries])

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
            Audit Log ({windowedEntries.length})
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

      {/* Period presets & custom From / To range */}
      <div className="space-y-2 rounded-lg border bg-muted/25 p-2.5">
        <div className="flex flex-wrap items-center gap-1">
          <CalendarRange className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {HISTORY_RANGE_PRESETS.map((preset) => {
            const active = rangePreset === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                title={preset.title}
                onClick={() => selectPreset(preset.id)}
                className={cn(
                  'rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                  active
                    ? 'bg-primary text-primary-foreground shadow-2xs'
                    : 'bg-background/80 text-muted-foreground hover:bg-accent hover:text-foreground',
                )}
              >
                {preset.label}
              </button>
            )
          })}
          {rangePreset === 'custom' && (
            <span className="rounded-md bg-primary/15 px-2 py-1 text-[11px] font-medium text-primary">
              Custom
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="w-8 shrink-0 font-medium">From</span>
            <Input
              type="datetime-local"
              aria-label="History from date"
              value={
                rangePreset === 'custom'
                  ? customFrom
                  : toLocalDateTimeInput(visuals.rangeStartMs)
              }
              onChange={(e) => handleCustomFromChange(e.target.value)}
              className="h-7 flex-1 bg-background px-2 text-[11px]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="w-8 shrink-0 font-medium">To</span>
            <Input
              type="datetime-local"
              aria-label="History to date"
              value={
                rangePreset === 'custom'
                  ? customTo
                  : toLocalDateTimeInput(visuals.rangeEndMs)
              }
              onChange={(e) => handleCustomToChange(e.target.value)}
              className="h-7 flex-1 bg-background px-2 text-[11px]"
            />
          </label>
        </div>

        {hasInvertedCustomRange && (
          <p className="text-[11px] text-amber-600 dark:text-amber-400">
            End date is before start date — swapped automatically.
          </p>
        )}
      </div>

      {/* Sub-tabs matching Fields tab: Tags + dot-prefixed property groups + All */}
      <div className="flex flex-wrap items-center gap-1.5 border-b pb-2.5">
        <button
          type="button"
          onClick={() => setActiveSubTab('tags')}
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
            effectiveSubTab === 'tags'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <Tag className="h-3 w-3" />
          <span>Tags</span>
          <span className="text-[10px] opacity-80">
            ({viewMode === 'visuals' ? visuals.tagTracks.length : tagEntries.length})
          </span>
        </button>

        {historyGroups.map((grp) => (
          <button
            key={grp.tabKey}
            type="button"
            onClick={() => setActiveSubTab(grp.tabKey)}
            className={cn(
              'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors',
              effectiveSubTab === grp.tabKey
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <span>{grp.title}</span>
            <span className="text-[10px] opacity-80">
              ({viewMode === 'visuals' ? grp.trackCount : grp.logEntries.length})
            </span>
          </button>
        ))}

        <button
          type="button"
          onClick={() => setActiveSubTab('all')}
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
            effectiveSubTab === 'all'
              ? 'border-primary bg-primary text-primary-foreground'
              : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
          )}
        >
          <span>All</span>
          <span className="text-[10px] opacity-80">
            ({viewMode === 'visuals' ? totalTrackCount : windowedEntries.length})
          </span>
        </button>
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
          {visibleTagTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <Tag className="h-3.5 w-3.5" />
                Tags Heartbeat
              </div>
              <div className="space-y-2">
                {visibleTagTracks.map((track) => (
                  <UptimeKumaTrackCard
                    key={track.id}
                    track={track}
                    rangeStartMs={visuals.rangeStartMs}
                    rangeEndMs={visuals.rangeEndMs}
                    isLiveEnd={isLiveEnd}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 2. Numeric Property Charts */}
          {visibleNumericTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <Activity className="h-3.5 w-3.5" />
                Numeric Properties
              </div>
              <div className="space-y-2">
                {visibleNumericTracks.map((track) => (
                  <NumericChartCard
                    key={track.key}
                    track={track}
                    rangeStartMs={visuals.rangeStartMs}
                    rangeEndMs={visuals.rangeEndMs}
                    isLiveEnd={isLiveEnd}
                  />
                ))}
              </div>
            </div>
          )}

          {/* 3. Home Assistant Horizontal State Timeline Bars */}
          {visibleTextTracks.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <History className="h-3.5 w-3.5" />
                Text &amp; State Timeline
              </div>
              <div className="space-y-2">
                {visibleTextTracks.map((track) => (
                  <HaStateBarCard
                    key={track.key}
                    track={track}
                    rangeStartMs={visuals.rangeStartMs}
                    rangeEndMs={visuals.rangeEndMs}
                    isLiveEnd={isLiveEnd}
                  />
                ))}
              </div>
            </div>
          )}

          {visibleTagTracks.length === 0 &&
            visibleNumericTracks.length === 0 &&
            visibleTextTracks.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
                <History className="h-5 w-5 opacity-60" />
                <p className="font-medium text-foreground">
                  {totalTrackCount === 0
                    ? 'No history recorded yet'
                    : 'No timeline data in this tab'}
                </p>
                <p>
                  {totalTrackCount === 0
                    ? 'Tags, numeric metrics, and property state changes will plot here automatically.'
                    : 'Try another group tab or adjust the selected date range.'}
                </p>
              </div>
            )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredLog.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
              <History className="h-5 w-5 opacity-60" />
              <p className="font-medium text-foreground">
                No audit entries in selected tab &amp; range
              </p>
              {rangePreset !== 'all' && entries.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={() => selectPreset('all')}
                >
                  Show all ({entries.length})
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredLog.map((entry) => {
                const showTagsInRow =
                  effectiveSubTab === 'all' || effectiveSubTab === 'tags'
                const visibleFieldChanges =
                  effectiveSubTab === 'tags'
                    ? []
                    : activeGroup
                      ? entry.fieldChanges.filter((ch) =>
                          activeGroup.keys.has(ch.key),
                        )
                      : entry.fieldChanges
                const hasTagDiff =
                  showTagsInRow &&
                  (entry.tagsAdded.length > 0 || entry.tagsRemoved.length > 0)
                const hasFieldDiff = visibleFieldChanges.length > 0
                const groupedFields = hasFieldDiff
                  ? groupFieldsByPrefix(visibleFieldChanges)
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
