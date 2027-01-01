import { and, eq, inArray, isNull, lt, max, min, notInArray, or, sql } from 'drizzle-orm'
import type { AppDatabase } from '@/db/client'
import {
  appSettings,
  checkAverages,
  checks,
  componentHistory,
  components,
  historySeries,
  historyStatuses,
} from '@/db/schema'
import { MAX_CHANGES_PER_COMPONENT } from '@/domain/history'
import {
  DEFAULT_RETENTION,
  findRetentionProblem,
  type HistoryRetention,
  type HistoryUsage,
} from '@/domain/retention'
import type { CheckItem, SeriesPoint } from '@/domain/schema'

const DAY = 24 * 60 * 60
const seconds = (ms: number) => Math.floor(ms / 1000)

interface PendingCheck {
  readonly t: number
  readonly componentId: string
  readonly key: string
  readonly value: number | null
  readonly status: string
}

const GLOBAL_KEY = '__blastmesh_pending_checks__'
/** Two rounds of a mesh ten times larger than usual. */
const MAX_PENDING = 1_000

// On globalThis: the boot plugin and the route handlers can live in separate bundles.
function pending(): Array<PendingCheck> {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_KEY] ??= []
  return g[GLOBAL_KEY] as Array<PendingCheck>
}

/**
 * Keeps one check in memory until the next flush. Writing each on its own would rewrite the same
 * page of the database again and again. A crash loses a minute of checks, but no change of a status.
 */
export function recordCheck(
  db: AppDatabase,
  check: {
    readonly componentId: string
    readonly values: ReadonlyArray<readonly [key: string, value: number | null]>
    readonly statusSlugs: ReadonlyArray<string>
  },
  nowMs: number = Date.now(),
): void {
  const queue = pending()
  const values = check.values.length > 0 ? check.values : [['', null] as const]
  for (const [key, value] of values) {
    queue.push({
      t: seconds(nowMs),
      componentId: check.componentId,
      key,
      value,
      status: [...check.statusSlugs].sort().join('+'),
    })
  }
  if (queue.length >= MAX_PENDING) flushChecks(db)
}

export function flushChecks(db: AppDatabase): void {
  const queue = pending()
  if (queue.length === 0) return
  const batch = queue.slice()
  db.transaction((tx) => {
    const seriesKey = (componentId: string, key: string) => `${componentId}\n${key}`
    const seriesIds = new Map(
      tx.select().from(historySeries).all().map((s) => [seriesKey(s.componentId, s.key), s.id]),
    )
    const statusIds = new Map(
      tx.select().from(historyStatuses).all().map((s) => [s.slug, s.id]),
    )
    const rows = batch.map(({ t, componentId, key, value, status }) => {
      let series = seriesIds.get(seriesKey(componentId, key))
      if (series === undefined) {
        series = tx.insert(historySeries).values({ componentId, key }).returning().get().id
        seriesIds.set(seriesKey(componentId, key), series)
      }
      let statusId = status === '' ? null : statusIds.get(status)
      if (statusId === undefined) {
        statusId = tx.insert(historyStatuses).values({ slug: status }).returning().get().id
        statusIds.set(status, statusId)
      }
      return { t, series, value, status: statusId }
    })
    rows.sort((a, b) => a.t - b.t || a.series - b.series)
    tx.insert(checks)
      .values(rows)
      .onConflictDoUpdate({
        target: [checks.t, checks.series],
        set: { value: sql`excluded.value`, status: sql`excluded.status` },
      })
      .run()
  })
  // Only now: after an error they are tried again.
  queue.splice(0, batch.length)
}

const RETENTION_KEY = 'history.retention'

export function getRetention(db: AppDatabase): HistoryRetention {
  const row = db.select().from(appSettings).where(eq(appSettings.key, RETENTION_KEY)).get()
  if (!row) return DEFAULT_RETENTION
  // Saved before statuses had their own setting.
  const saved = row.value as Omit<HistoryRetention, 'statusesDays'> & Partial<HistoryRetention>
  return { ...saved, statusesDays: saved.statusesDays ?? saved.checksDays }
}

export function saveRetention(db: AppDatabase, retention: HistoryRetention): void {
  const problem = findRetentionProblem(retention)
  if (problem) throw new Error(problem)
  const row = { value: retention, updatedAt: new Date().toISOString() }
  db.insert(appSettings)
    .values({ key: RETENTION_KEY, ...row })
    .onConflictDoUpdate({ target: appSettings.key, set: row })
    .run()
}

/** Steps with any averages, finest first. One lookup per step instead of a scan of the table. */
function listSteps(db: AppDatabase): ReadonlyArray<number> {
  const steps: Array<number> = []
  for (;;) {
    const next = db
      .select({ step: min(checkAverages.step) })
      .from(checkAverages)
      .where(sql`${checkAverages.step} > ${steps.at(-1) ?? 0}`)
      .get()?.step
    if (next === null || next === undefined) return steps
    steps.push(next)
  }
}

/** Start of the oldest and the newest period; step 0 stands for the checks. */
function findSpan(db: AppDatabase, step: number): { from: number; to: number } | null {
  // Apart, because SQLite answers min and max from the key only one at a time.
  const edge = (pick: typeof min | typeof max) =>
    step === 0
      ? db.select({ t: pick(checks.t) }).from(checks).get()?.t
      : db
          .select({ t: pick(checkAverages.t) })
          .from(checkAverages)
          .where(eq(checkAverages.step, step))
          .get()?.t
  const from = edge(min)
  const to = edge(max)
  return typeof from === 'number' && typeof to === 'number' ? { from, to } : null
}

/** Averages every period that has ended since the last run, each level from the one before it. */
export function rollUp(db: AppDatabase, retention: HistoryRetention, nowMs: number): void {
  flushChecks(db)
  for (const tier of retention.tiers) {
    const step = tier.stepMinutes * 60
    const end = Math.floor(seconds(nowMs) / step) * step
    const done = findSpan(db, step)
    const since = done ? done.to + step : 0
    if (since >= end) continue
    // The coarsest level that fits: it is the smallest, and after a change of the settings
    // it may reach further back than the finer ones.
    const source = listSteps(db).filter((s) => s < step && step % s === 0).at(-1) ?? 0
    const start = sql`t - t % ${step}`
    db.run(
      source === 0
        ? sql`INSERT OR IGNORE INTO check_averages (step, t, series, n, sum, min, max)
              SELECT ${step}, ${start}, series, count(value), sum(value), min(value), max(value)
              FROM checks WHERE t >= ${since} AND t < ${end} AND value IS NOT NULL
              GROUP BY 2, 3 ORDER BY 2, 3`
        : sql`INSERT OR IGNORE INTO check_averages (step, t, series, n, sum, min, max)
              SELECT ${step}, ${start}, series, sum(n), sum(sum), min(min), max(max)
              FROM check_averages WHERE step = ${source} AND t >= ${since} AND t < ${end}
              GROUP BY 2, 3 ORDER BY 2, 3`,
    )
  }
}

/** Deletes what has expired. Call it after `rollUp`, which still needs the old rows. */
export function pruneHistory(db: AppDatabase, retention: HistoryRetention, nowMs: number): void {
  const now = seconds(nowMs)
  db.transaction((tx) => {
    // A row goes as a whole once both halves have expired: clearing one would rewrite every row.
    const checksDays = Math.max(retention.checksDays, retention.statusesDays)
    tx.delete(checks).where(lt(checks.t, now - checksDays * DAY)).run()
    tx.delete(checkAverages)
      .where(
        or(
          notInArray(checkAverages.step, retention.tiers.map((t) => t.stepMinutes * 60)),
          ...retention.tiers.map((t) =>
            and(
              eq(checkAverages.step, t.stepMinutes * 60),
              lt(checkAverages.t, now - t.keepDays * DAY),
            ),
          ),
        ),
      )
      .run()
    tx.delete(historySeries)
      .where(notInArray(historySeries.componentId, tx.select({ id: components.id }).from(components)))
      .run()

    const forgetBefore = (iso: string, componentId?: string) => {
      const ofComponent = componentId === undefined ? undefined : eq(componentHistory.componentId, componentId)
      tx.delete(componentHistory).where(and(lt(componentHistory.createdAt, iso), ofComponent)).run()
      tx.update(components)
        .set({ historyFrom: iso })
        .where(
          and(
            or(isNull(components.historyFrom), lt(components.historyFrom, iso)),
            componentId === undefined ? undefined : eq(components.id, componentId),
          ),
        )
        .run()
    }
    forgetBefore(new Date(nowMs - retention.changesDays * DAY * 1000).toISOString())
    const tooMany = tx
      .select({ id: componentHistory.componentId })
      .from(componentHistory)
      .groupBy(componentHistory.componentId)
      .having(sql`count(*) > ${MAX_CHANGES_PER_COMPONENT}`)
      .all()
    for (const { id } of tooMany) {
      const oldestKept = tx
        .select({ createdAt: componentHistory.createdAt })
        .from(componentHistory)
        .where(eq(componentHistory.componentId, id))
        .orderBy(sql`${componentHistory.createdAt} DESC`)
        .limit(1)
        .offset(MAX_CHANGES_PER_COMPONENT - 1)
        .get()
      if (oldestKept) forgetBefore(oldestKept.createdAt, id)
    }
  })
}

/** Points of a chart. */
const SERIES_POINTS = 150
/** After such a break the line is not carried on. */
const MIN_BREAK = 15 * 60

const round = (v: number) => (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10)

/**
 * Measurements of components in a period, as `componentId` → key → points. Uses the finest level
 * the chart can show, and the other levels where that one has nothing yet or any more.
 */
export function readSeries(
  db: AppDatabase,
  params: {
    readonly componentIds: ReadonlyArray<string>
    readonly keys: ReadonlyArray<string> | null
    readonly startMs: number
    readonly endMs: number
  },
  nowMs: number = Date.now(),
): ReadonlyMap<string, Readonly<Record<string, ReadonlyArray<SeriesPoint>>>> {
  flushChecks(db)
  const wanted = params.keys
  const series = db
    .select()
    .from(historySeries)
    .where(inArray(historySeries.componentId, [...params.componentIds]))
    .all()
    .filter((s) => s.key !== '' && (wanted === null || wanted.includes(s.key)))
  if (series.length === 0) return new Map()

  const start = seconds(params.startMs)
  const end = seconds(params.endMs) + 1
  const slotSize = Math.max(1, (end - start) / SERIES_POINTS)
  const valuesFrom = seconds(nowMs) - getRetention(db).checksDays * DAY
  const levels = [0, ...listSteps(db)].flatMap((step) => {
    const span = findSpan(db, step)
    if (!span) return []
    if (step > 0) return [{ step, from: span.from, to: span.to + step }]
    return [{ step, from: Math.max(span.from, valuesFrom), to: Infinity }]
  })
  const best = levels.filter((l) => l.step <= slotSize).length - 1
  const parts: Array<{ step: number; from: number; to: number }> = []
  let [covered, coveredTo] = [end, start]
  const take = (level: (typeof levels)[number], from: number, to: number) => {
    const part = { step: level.step, from: Math.max(from, level.from), to: Math.min(to, level.to) }
    if (part.from >= part.to) return
    parts.push(part)
    covered = Math.min(covered, part.from)
    coveredTo = Math.max(coveredTo, part.to)
  }
  const first = Math.max(0, best)
  if (levels[first]) take(levels[first], start, end)
  // Older than this level keeps: coarser ones. Newer than its last finished period: finer ones.
  for (const level of levels.slice(first + 1)) take(level, start, covered)
  for (const level of levels.slice(0, first).reverse()) take(level, coveredTo, end)
  parts.sort((a, b) => a.from - b.from)

  const ids = sql.join(series.map((s) => sql`${s.id}`), sql`, `)
  const points = new Map<number, Array<SeriesPoint>>(series.map((s) => [s.id, []]))
  const lastAt = new Map<number, number>()
  for (const { step, from, to } of parts) {
    const slot = Math.max(1, Math.ceil(slotSize / Math.max(1, step))) * Math.max(1, step)
    // Numbers are bound as REAL, and a REAL division would not group anything.
    const group = sql`CAST(t / ${slot} AS INTEGER)`
    const rows = db.all<{ at: number; series: number; avg: number; min: number; max: number }>(
      step === 0
        ? sql`SELECT min(t) AS at, series, avg(value) AS avg, min(value) AS min, max(value) AS max
              FROM checks WHERE t >= ${from} AND t < ${to} AND value IS NOT NULL AND series IN (${ids})
              GROUP BY ${group}, series ORDER BY ${group}`
        : sql`SELECT min(t) AS at, series, sum(sum) / sum(n) AS avg, min(min) AS min, max(max) AS max
              FROM check_averages WHERE step = ${step} AND t >= ${from} AND t < ${to} AND series IN (${ids})
              GROUP BY ${group}, series ORDER BY ${group}`,
    )
    for (const row of rows) {
      const list = points.get(row.series)!
      const last = lastAt.get(row.series)
      if (last !== undefined && row.at - last > Math.max(MIN_BREAK, 3 * slot)) {
        list.push([(last + 1) * 1000, null, null, null])
      }
      list.push([row.at * 1000, round(row.avg), round(row.min), round(row.max)])
      lastAt.set(row.series, row.at)
    }
  }

  const result = new Map<string, Record<string, ReadonlyArray<SeriesPoint>>>()
  for (const s of series) {
    const list = points.get(s.id)!
    if (list.length === 0) continue
    result.set(s.componentId, { ...result.get(s.componentId), [s.key]: list })
  }
  return result
}

/** Single checks of a component, newest first, each with what is still kept of it. */
export function listChecks(
  db: AppDatabase,
  params: {
    readonly componentId: string
    readonly startMs: number
    readonly endMs: number
    readonly limit: number
  },
  nowMs: number = Date.now(),
): ReadonlyArray<CheckItem> {
  flushChecks(db)
  const { checksDays, statusesDays } = getRetention(db)
  const isKept = (t: number, days: number) => t >= seconds(nowMs) - days * DAY
  return db
    .select({
      t: checks.t,
      key: historySeries.key,
      value: checks.value,
      status: historyStatuses.slug,
    })
    .from(checks)
    .innerJoin(historySeries, eq(historySeries.id, checks.series))
    .leftJoin(historyStatuses, eq(historyStatuses.id, checks.status))
    .where(
      and(
        eq(historySeries.componentId, params.componentId),
        sql`${checks.t} BETWEEN ${seconds(params.startMs)} AND ${seconds(params.endMs)}`,
      ),
    )
    .orderBy(sql`${checks.t} DESC`)
    .limit(params.limit)
    .all()
    .map((r) => ({
      at: r.t * 1000,
      key: r.key,
      value: isKept(r.t, checksDays) ? r.value : null,
      statusTags: isKept(r.t, statusesDays) ? (r.status?.split('+') ?? []) : [],
    }))
}

export function readUsage(db: AppDatabase, nowMs: number): HistoryUsage {
  flushChecks(db)
  const pragma = (name: string) =>
    Object.values(db.get<Record<string, number>>(sql.raw(`PRAGMA ${name}`)))[0] ?? 0
  const countOf = (query: ReturnType<typeof sql>) => db.get<{ n: number }>(query).n
  const week = new Date(nowMs - 7 * DAY * 1000).toISOString()
  const recent = db.get<{ n: number; first: string | null }>(
    sql`SELECT count(*) AS n, min(created_at) AS first FROM component_history WHERE created_at >= ${week}`,
  )
  const recentDays = recent.first ? (nowMs - Date.parse(recent.first)) / (DAY * 1000) : 1
  return {
    usedBytes: (pragma('page_count') - pragma('freelist_count')) * pragma('page_size'),
    checks: countOf(sql`SELECT count(*) AS n FROM checks`),
    averages: listSteps(db).map((step) => ({
      stepMinutes: step / 60,
      rows: countOf(sql`SELECT count(*) AS n FROM check_averages WHERE step = ${step}`),
    })),
    changes: countOf(sql`SELECT count(*) AS n FROM component_history`),
    // As in the last hour.
    checksPerDay: 24 * countOf(sql`SELECT count(*) AS n FROM checks WHERE t >= ${seconds(nowMs) - 3600}`),
    changesPerDay: Math.ceil(recent.n / Math.max(1, recentDays)),
    series: countOf(sql`SELECT count(*) AS n FROM history_series WHERE key <> ''`),
  }
}
