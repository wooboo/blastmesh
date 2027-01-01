import { memo, useRef, useState, type PointerEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { ColorDot } from '@/components/mesh/FilterChip'
import { NO_RECORD, UNSET, type TagHistoryTrack } from '@/domain/history-timeline'
import type { HistoryRow, HistorySection } from '@/domain/mesh-history'
import { colorForStateValue, formatAxisStamp, formatDuration } from '@/lib/history-format'
import { cn } from '@/lib/utils'

interface Period {
  readonly startMs: number
  readonly endMs: number
  readonly nowMs: number
}

const ROW_GRID =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 md:grid-cols-[13rem_minmax(0,1fr)_11rem]'
const BAR_CELL = 'col-span-2 row-start-2 md:col-span-1 md:col-start-2 md:row-start-1'

function formatShare(pct: number, durationMs: number): string {
  return durationMs > 0 && pct < 0.1 ? '<0.1%' : `${pct.toFixed(1)}%`
}

function TagBar({ track }: { readonly track: TagHistoryTrack }) {
  return (
    <div className="flex h-5 items-stretch gap-px sm:gap-[2px]">
      {track.beats.map((beat) => (
        <span
          key={beat.id}
          className={cn(
            'flex flex-1 flex-col gap-px overflow-hidden rounded-[2px]',
            beat.activeTags.length === 0 && 'bg-muted',
          )}
          style={{ opacity: !beat.isRecorded ? 0.25 : beat.activeTags.length === 0 ? 0.7 : 1 }}
        >
          {beat.activeTags.map((t) => (
            <span key={t.slug} className="flex-1" style={{ backgroundColor: t.color }} />
          ))}
        </span>
      ))}
    </div>
  )
}

function StateBar({
  row,
  track,
  period,
}: {
  readonly row: HistoryRow
  readonly track: Extract<HistoryRow['track'], { kind: 'state' }>
  readonly period: Period
}) {
  const span = period.endMs - period.startMs
  return (
    <div className="relative h-6 overflow-hidden rounded-sm bg-muted/50">
      {track.segments.map((s) =>
        s.value === NO_RECORD || s.value === UNSET ? null : (
          <span
            key={`${row.id}-${s.startMs}`}
            className="absolute inset-y-0 flex min-w-[2px] items-center overflow-hidden border-r border-background/50 px-1 text-[10px] font-medium text-white"
            style={{
              left: `${((s.startMs - period.startMs) / span) * 100}%`,
              width: `${s.pct}%`,
              backgroundColor: colorForStateValue(track.key, s.value),
            }}
          >
            {s.pct >= 10 && <span className="truncate">{s.value}</span>}
          </span>
        ),
      )}
    </div>
  )
}

function NumberBar({
  track,
  period,
}: {
  readonly track: Extract<HistoryRow['track'], { kind: 'number' }>
  readonly period: Period
}) {
  const span = period.endMs - period.startMs
  const range = track.max - track.min
  const x = (ts: number) => (((ts - period.startMs) / span) * 1000).toFixed(1)
  const y = (v: number) => (range === 0 ? 14 : 26 - ((v - track.min) / range) * 24).toFixed(1)
  let path = ''
  let spread = ''
  let drawing = false
  for (const [ts, value, min, max] of track.points) {
    if (value === null) {
      drawing = false
      continue
    }
    path += drawing ? `L${x(ts)} ${y(value)}` : `M${x(ts)} ${y(value)}`
    if (min !== null && max !== null && min < max) spread += `M${x(ts)} ${y(min)}V${y(max)}`
    drawing = true
  }
  return (
    <svg
      viewBox="0 0 1000 28"
      preserveAspectRatio="none"
      className="block h-7 w-full rounded-sm bg-muted/40 text-blue-600 dark:text-blue-400"
      aria-hidden
    >
      <path
        d={spread}
        stroke="currentColor"
        strokeOpacity="0.3"
        strokeWidth="3"
        vectorEffect="non-scaling-stroke"
      />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function Summary({ row }: { readonly row: HistoryRow }) {
  const { track } = row
  if (!row.hadIt) return <span className="text-muted-foreground">never</span>
  if (track.kind === 'state') {
    const latest = track.segments.at(-1)?.value
    return latest === UNSET ? (
      <span className="text-muted-foreground">not set now</span>
    ) : (
      <span title={latest} className="truncate">
        {latest}
      </span>
    )
  }
  if (track.kind === 'number') {
    return (
      <span className="tabular-nums">
        {track.latest ?? '–'}{' '}
        {track.min !== track.max && (
          <span className="text-muted-foreground">
            ({track.min}–{track.max})
          </span>
        )}
      </span>
    )
  }
  const members = track.tags.members
    .filter((m) => m.durationMs > 0)
    .sort((a, b) => b.durationMs - a.durationMs)
  return members.map((m) => (
    <span
      key={m.slug}
      title={`${m.name}: ${formatDuration(m.durationMs)}`}
      className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums"
    >
      {members.length > 1 && (
        <>
          <ColorDot color={m.color} />
          <span className="text-muted-foreground">{m.leaf}</span>
        </>
      )}
      {formatShare(m.activePct, m.durationMs)}
    </span>
  ))
}

/** What a row shows at one moment. */
function describeAt(row: HistoryRow, ts: number, period: Period): string {
  const { track } = row
  const stamp = (ms: number) => formatAxisStamp(ms, period.endMs - period.startMs)
  if (track.kind === 'tags') {
    const beat = track.tags.beats.find((b) => ts < b.endMs) ?? track.tags.beats.at(-1)
    if (!beat) return ''
    const what = beat.isRecorded && beat.activeTags.length === 0 ? 'Without it' : beat.label
    return `${what} · ${stamp(beat.startMs)} – ${stamp(beat.endMs)}`
  }
  if (track.kind === 'state') {
    const segment = track.segments.find((s) => ts >= s.startMs && ts < s.endMs)
    return segment ? `${segment.value} · ${stamp(segment.startMs)} – ${stamp(segment.endMs)}` : ''
  }
  const point = track.points.filter(([at]) => at <= ts).at(-1)
  if (!point || point[1] === null) return `No record · ${stamp(ts)}`
  const [at, value, min, max] = point
  const spread = min !== null && max !== null && min < max ? ` (${min}–${max})` : ''
  return `${value}${spread} · ${stamp(at)}`
}

const Row = memo(function Row({
  row,
  label,
  isComponentLabel,
  graph,
  period,
  onPoint,
}: {
  readonly row: HistoryRow
  readonly label: string
  readonly isComponentLabel: boolean
  readonly graph: string
  readonly period: Period
  readonly onPoint: (text: string | null) => void
}) {
  const { track } = row

  function handlePointer(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const share = Math.min(0.9999, Math.max(0, (e.clientX - box.left) / box.width))
    e.currentTarget
      .closest<HTMLElement>('[data-history]')
      ?.style.setProperty('--cursor', `${share * 100}%`)
    const ts = period.startMs + share * (period.endMs - period.startMs)
    onPoint(`${label}: ${describeAt(row, ts, period)}`)
  }

  return (
    <li className={cn(ROW_GRID, 'py-1')}>
      {isComponentLabel ? (
        <Link
          to="/"
          search={{ graph, selected: row.slug }}
          title={label}
          className="truncate text-xs font-medium hover:underline"
        >
          {label}
        </Link>
      ) : (
        <span title={label} className="truncate text-xs">
          {label}
        </span>
      )}
      <div
        className={cn(
          BAR_CELL,
          // One line through all rows, so that what happened together is easy to see.
          'relative touch-pan-y after:pointer-events-none after:absolute after:inset-y-[-4px] after:left-[var(--cursor,-9999px)] after:w-px after:bg-foreground/60',
        )}
        onPointerMove={handlePointer}
        onPointerDown={handlePointer}
      >
        {track.kind === 'tags' ? (
          <TagBar track={track.tags} />
        ) : track.kind === 'state' ? (
          <StateBar row={row} track={track} period={period} />
        ) : (
          <NumberBar track={track} period={period} />
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2 text-[11px]">
        <Summary row={row} />
      </div>
    </li>
  )
})

export function HistorySectionCard({
  section,
  groupBy,
  graph,
  period,
}: {
  readonly section: HistorySection
  readonly groupBy: 'subject' | 'component'
  readonly graph: string
  readonly period: Period
}) {
  const [pointed, setPointed] = useState<string | null>(null)
  const cardRef = useRef<HTMLElement>(null)
  const span = period.endMs - period.startMs
  const isLive = period.endMs >= period.nowMs - 1_000

  return (
    <section
      ref={cardRef}
      aria-label={section.title}
      className="rounded-lg border bg-card px-3 pt-2.5 pb-2"
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return
        setPointed(null)
        cardRef.current
          ?.closest<HTMLElement>('[data-history]')
          ?.style.removeProperty('--cursor')
      }}
    >
      <div className="flex min-h-5 items-baseline justify-between gap-3">
        <h2 className="shrink-0 text-sm font-semibold">
          {section.title}{' '}
          {groupBy === 'subject' && (
            <span className="text-xs font-normal text-muted-foreground">{section.rows.length}</span>
          )}
        </h2>
        <p aria-live="off" className="min-w-0 truncate text-xs text-muted-foreground">
          {pointed}
        </p>
      </div>
      <div className={cn(ROW_GRID, 'mt-1')}>
        <div
          className={cn(BAR_CELL, 'flex justify-between text-[10px] text-muted-foreground tabular-nums')}
        >
          <span>{formatAxisStamp(period.startMs, span)}</span>
          <span>{formatAxisStamp(period.startMs + span / 2, span)}</span>
          <span>{isLive ? 'now' : formatAxisStamp(period.endMs, span)}</span>
        </div>
      </div>
      <ul>
        {section.rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            label={groupBy === 'subject' ? row.name : row.subject}
            isComponentLabel={groupBy === 'subject'}
            graph={graph}
            period={period}
            onPoint={setPointed}
          />
        ))}
      </ul>
    </section>
  )
}
