import { and, desc, eq, gt, gte, inArray, isNotNull, lt, lte, max, min, ne, notInArray, or, sql } from 'drizzle-orm'
import type { ReadDb, Store, Tables, TxDb } from '@/db/client'
import { MAX_CHANGES_PER_COMPONENT } from '@/domain/history'
import {
  DEFAULT_RETENTION,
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

interface PendingState {
  readonly queue: Array<PendingCheck>
  flushing: Promise<void> | null
}

const GLOBAL_KEY = '__blastmesh_pending_checks__'
/** Two rounds of a mesh ten times larger than usual. */
const MAX_PENDING = 1_000

// On globalThis: the boot plugin and the route handlers can live in separate bundles.
function pendingState(): PendingState {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_KEY] ??= { queue: [], flushing: null } satisfies PendingState
  return g[GLOBAL_KEY] as PendingState
}

export function hasPendingChecks(): boolean {
  return pendingState().queue.length > 0
}

/**
 * Keeps one check in memory until the next flush. Writing each on its own would rewrite the same
 * page of the database again and again. A crash loses a minute of checks, but no change of a status.
 */
export async function recordCheck(
  store: Store,
  check: {
    readonly componentId: string
    readonly values: ReadonlyArray<readonly [key: string, value: number | null]>
    readonly statusSlugs: ReadonlyArray<string>
  },
  nowMs: number = Date.now(),
): Promise<void> {
  const { queue } = pendingState()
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
  if (queue.length >= MAX_PENDING) await flushChecks(store)
}

export async function flushChecks(store: Store): Promise<void> {
  const state = pendingState()
  // Serialize flushes so two overlapping calls never write the same queued prefix twice.
  while (state.flushing) {
    await state.flushing.catch(() => {})
  }
  if (state.queue.length === 0) return

  const run = (async () => {
    const batch = state.queue.slice()
    await store.transaction(async (tx) => {
      const { t } = store
      const seriesKey = (componentId: string, key: string) => `${componentId}\n${key}`
      const seriesIds = new Map(
        (await tx.select().from(t.historySeries)).map((s) => [seriesKey(s.componentId, s.key), s.id]),
      )
      const statusIds = new Map(
        (await tx.select().from(t.historyStatuses)).map((s) => [s.slug, s.id]),
      )
      const byKey = new Map<
        string,
        { readonly t: number; readonly series: number; readonly value: number | null; readonly status: number | null }
      >()
      for (const { t: ts, componentId, key, value, status } of batch) {
        let series = seriesIds.get(seriesKey(componentId, key))
        if (series === undefined) {
          await tx.insert(t.historySeries).values({ componentId, key }).onConflictDoNothing()
          const [row] = await tx
            .select()
            .from(t.historySeries)
            .where(and(eq(t.historySeries.componentId, componentId), eq(t.historySeries.key, key)))
          series = row!.id
          seriesIds.set(seriesKey(componentId, key), series)
        }
        let statusId = status === '' ? null : statusIds.get(status)
        if (statusId === undefined) {
          await tx.insert(t.historyStatuses).values({ slug: status }).onConflictDoNothing()
          const [row] = await tx
            .select()
            .from(t.historyStatuses)
            .where(eq(t.historyStatuses.slug, status))
          statusId = row!.id
          statusIds.set(status, statusId)
        }
        byKey.set(`${ts}\n${series}`, { t: ts, series, value, status: statusId })
      }
      const rows = Array.from(byKey.values()).sort((a, b) => a.t - b.t || a.series - b.series)
      if (rows.length > 0) {
        await tx
          .insert(t.checks)
          .values(rows)
          .onConflictDoUpdate({
            target: [t.checks.t, t.checks.series],
            set: { value: sql`excluded.value`, status: sql`excluded.status` },
          })
      }
    })
    // Only now: after an error the batch stays queued to be tried again,
    // and anything pushed during the flush stays after it.
    state.queue.splice(0, batch.length)
  })()

  state.flushing = run
  try {
    await run
  } finally {
    state.flushing = null
  }
}

const RETENTION_KEY = 'history.retention'

export async function getRetentionTx(db: ReadDb, t: Tables): Promise<HistoryRetention> {
  const [row] = await db.select().from(t.appSettings).where(eq(t.appSettings.key, RETENTION_KEY))
  if (!row) return DEFAULT_RETENTION
  // Saved before statuses had their own setting.
  const saved = row.value as Omit<HistoryRetention, 'statusesDays'> & Partial<HistoryRetention>
  return { ...saved, statusesDays: saved.statusesDays ?? saved.checksDays }
}

export async function getRetention(store: Store): Promise<HistoryRetention> {
  return getRetentionTx(store.db, store.t)
}

export async function saveRetentionTx(
  tx: TxDb,
  t: Tables,
  retention: HistoryRetention,
): Promise<void> {
  const row = { value: retention, updatedAt: new Date().toISOString() }
  await tx
    .insert(t.appSettings)
    .values({ key: RETENTION_KEY, ...row })
    .onConflictDoUpdate({ target: t.appSettings.key, set: row })
}

export async function saveRetention(store: Store, retention: HistoryRetention): Promise<void> {
  await store.transaction((tx) => saveRetentionTx(tx, store.t, retention))
}

/** Steps with any averages, finest first. One lookup per step instead of a scan of the table. */
async function listStepsTx(db: ReadDb, t: Tables): Promise<ReadonlyArray<number>> {
  const steps: Array<number> = []
  for (;;) {
    const [row] = await db
      .select({ step: min(t.checkAverages.step) })
      .from(t.checkAverages)
      .where(gt(t.checkAverages.step, steps.at(-1) ?? 0))
    const next = row?.step
    if (next === null || next === undefined) return steps
    steps.push(Number(next))
  }
}

/** Start of the oldest and the newest period; step 0 stands for the checks. */
async function findSpanTx(
  db: ReadDb,
  t: Tables,
  step: number,
): Promise<{ from: number; to: number } | null> {
  // Apart, because SQLite answers min and max from the key only one at a time.
  const edge = async (pick: typeof min | typeof max) => {
    const [row] =
      step === 0
        ? await db.select({ t: pick(t.checks.t) }).from(t.checks)
        : await db
            .select({ t: pick(t.checkAverages.t) })
            .from(t.checkAverages)
            .where(eq(t.checkAverages.step, step))
    return row?.t
  }
  const from = await edge(min)
  const to = await edge(max)
  return from !== null && from !== undefined && to !== null && to !== undefined
    ? { from: Number(from), to: Number(to) }
    : null
}

/** Averages every period that has ended since the last run, each level from the one before it. */
export async function rollUpTx(
  tx: TxDb,
  t: Tables,
  retention: HistoryRetention,
  nowMs: number,
): Promise<void> {
  for (const tier of retention.tiers) {
    const step = tier.stepMinutes * 60
    const end = Math.floor(seconds(nowMs) / step) * step
    const done = await findSpanTx(tx, t, step)
    const since = done ? done.to + step : 0
    if (since >= end) continue
    // The coarsest level that fits: it is the smallest, and after a change of the settings
    // it may reach further back than the finer ones.
    const source = (await listStepsTx(tx, t)).filter((s) => s < step && step % s === 0).at(-1) ?? 0
    if (source === 0) {
      await tx
        .insert(t.checkAverages)
        .select(
          tx
            .select({
              step: sql<number>`cast(${step} as integer)`.as('step'),
              t: sql<number>`${t.checks.t} - ${t.checks.t} % cast(${step} as integer)`.as('t'),
              series: t.checks.series,
              n: sql<number>`cast(count(${t.checks.value}) as integer)`.as('n'),
              sum: sql<number>`sum(${t.checks.value})`.as('sum'),
              min: sql<number>`min(${t.checks.value})`.as('min'),
              max: sql<number>`max(${t.checks.value})`.as('max'),
            })
            .from(t.checks)
            .where(and(gte(t.checks.t, since), lt(t.checks.t, end), isNotNull(t.checks.value)))
            .groupBy(sql`2`, t.checks.series)
            .orderBy(sql`2`, t.checks.series),
        )
        .onConflictDoNothing()
    } else {
      await tx
        .insert(t.checkAverages)
        .select(
          tx
            .select({
              step: sql<number>`cast(${step} as integer)`.as('step'),
              t: sql<number>`${t.checkAverages.t} - ${t.checkAverages.t} % cast(${step} as integer)`.as('t'),
              series: t.checkAverages.series,
              n: sql<number>`cast(sum(${t.checkAverages.n}) as integer)`.as('n'),
              sum: sql<number>`sum(${t.checkAverages.sum})`.as('sum'),
              min: sql<number>`min(${t.checkAverages.min})`.as('min'),
              max: sql<number>`max(${t.checkAverages.max})`.as('max'),
            })
            .from(t.checkAverages)
            .where(
              and(
                eq(t.checkAverages.step, source),
                gte(t.checkAverages.t, since),
                lt(t.checkAverages.t, end),
              ),
            )
            .groupBy(sql`2`, t.checkAverages.series)
            .orderBy(sql`2`, t.checkAverages.series),
        )
        .onConflictDoNothing()
    }
  }
}

export async function rollUp(
  store: Store,
  retention: HistoryRetention,
  nowMs: number,
): Promise<void> {
  await flushChecks(store)
  await store.transaction((tx) => rollUpTx(tx, store.t, retention, nowMs))
}

/** Deletes what has expired. Call it after `rollUp`, which still needs the old rows. */
export async function pruneHistoryTx(
  tx: TxDb,
  t: Tables,
  retention: HistoryRetention,
  nowMs: number,
): Promise<void> {
  const now = seconds(nowMs)
  // A row goes as a whole once both halves have expired: clearing one would rewrite every row.
  const checksDays = Math.max(retention.checksDays, retention.statusesDays)
  await tx.delete(t.checks).where(lt(t.checks.t, now - checksDays * DAY))
  await tx.delete(t.checkAverages).where(
    or(
      notInArray(
        t.checkAverages.step,
        retention.tiers.map((tier) => tier.stepMinutes * 60),
      ),
      ...retention.tiers.map((tier) =>
        and(
          eq(t.checkAverages.step, tier.stepMinutes * 60),
          lt(t.checkAverages.t, now - tier.keepDays * DAY),
        ),
      ),
    ),
  )
  await tx
    .delete(t.historySeries)
    .where(notInArray(t.historySeries.componentId, tx.select({ id: t.components.id }).from(t.components)))

  const forgetBefore = async (iso: string, componentId?: string) => {
    const ofComponent =
      componentId === undefined ? undefined : eq(t.componentHistory.componentId, componentId)
    await tx.delete(t.componentHistory).where(and(lt(t.componentHistory.createdAt, iso), ofComponent))
    await tx
      .update(t.components)
      .set({ historyFrom: iso })
      .where(
        and(
          sql`coalesce(${t.components.historyFrom}, ${t.components.createdAt}) < ${iso}`,
          componentId === undefined ? undefined : eq(t.components.id, componentId),
        ),
      )
  }
  await forgetBefore(new Date(nowMs - retention.changesDays * DAY * 1000).toISOString())
  const tooMany = await tx
    .select({ id: t.componentHistory.componentId })
    .from(t.componentHistory)
    .groupBy(t.componentHistory.componentId)
    .having(sql`count(*) > ${MAX_CHANGES_PER_COMPONENT}`)
  for (const { id } of tooMany) {
    const [oldestKept] = await tx
      .select({ createdAt: t.componentHistory.createdAt })
      .from(t.componentHistory)
      .where(eq(t.componentHistory.componentId, id))
      .orderBy(desc(t.componentHistory.createdAt))
      .limit(1)
      .offset(MAX_CHANGES_PER_COMPONENT - 1)
    if (oldestKept) await forgetBefore(oldestKept.createdAt, id)
  }
}

export async function pruneHistory(
  store: Store,
  retention: HistoryRetention,
  nowMs: number,
): Promise<void> {
  await store.transaction((tx) => pruneHistoryTx(tx, store.t, retention, nowMs))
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
export async function readSeries(
  store: Store,
  params: {
    readonly componentIds: ReadonlyArray<string>
    readonly keys: ReadonlyArray<string> | null
    readonly startMs: number
    readonly endMs: number
  },
  nowMs: number = Date.now(),
): Promise<ReadonlyMap<string, Readonly<Record<string, ReadonlyArray<SeriesPoint>>>>> {
  await flushChecks(store)
  if (params.componentIds.length === 0) return new Map()

  const wanted = params.keys
  return store.transaction(async (tx) => {
    const { t } = store
    const series = (
      await tx
        .select()
        .from(t.historySeries)
        .where(inArray(t.historySeries.componentId, [...params.componentIds]))
    ).filter((s) => s.key !== '' && (wanted === null || wanted.includes(s.key)))
    if (series.length === 0) return new Map()

    const start = seconds(params.startMs)
    const end = seconds(params.endMs) + 1
    const slotSize = Math.max(1, (end - start) / SERIES_POINTS)
    const valuesFrom = seconds(nowMs) - (await getRetentionTx(tx, t)).checksDays * DAY
    const steps = [0, ...(await listStepsTx(tx, t))]
    const levels: Array<{ step: number; from: number; to: number }> = []
    for (const step of steps) {
      const span = await findSpanTx(tx, t, step)
      if (!span) continue
      if (step > 0) levels.push({ step, from: span.from, to: span.to + step })
      else levels.push({ step, from: Math.max(span.from, valuesFrom), to: Infinity })
    }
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

    const seriesIds = series.map((s) => s.id)
    const points = new Map<number, Array<SeriesPoint>>(series.map((s) => [s.id, []]))
    const lastOf = new Map<number, { readonly at: number; readonly slot: number }>()
    for (const { step, from, to } of parts) {
      const slot = Math.max(1, Math.ceil(slotSize / Math.max(1, step))) * Math.max(1, step)
      const rows =
        step === 0
          ? await tx
              .select({
                slot: sql<number>`cast(floor(${t.checks.t} / (${slot} * 1.0)) as bigint)`,
                series: t.checks.series,
                at: min(t.checks.t),
                avg: sql<number>`avg(${t.checks.value})`,
                min: sql<number>`min(${t.checks.value})`,
                max: sql<number>`max(${t.checks.value})`,
              })
              .from(t.checks)
              .where(
                and(
                  gte(t.checks.t, from),
                  lt(t.checks.t, to),
                  isNotNull(t.checks.value),
                  inArray(t.checks.series, seriesIds),
                ),
              )
              .groupBy(sql`1`, t.checks.series)
              .orderBy(sql`1`)
          : await tx
              .select({
                slot: sql<number>`cast(floor(${t.checkAverages.t} / (${slot} * 1.0)) as bigint)`,
                series: t.checkAverages.series,
                at: min(t.checkAverages.t),
                avg: sql<number>`sum(${t.checkAverages.sum}) / sum(${t.checkAverages.n})`,
                min: sql<number>`min(${t.checkAverages.min})`,
                max: sql<number>`max(${t.checkAverages.max})`,
              })
              .from(t.checkAverages)
              .where(
                and(
                  eq(t.checkAverages.step, step),
                  gte(t.checkAverages.t, from),
                  lt(t.checkAverages.t, to),
                  inArray(t.checkAverages.series, seriesIds),
                ),
              )
              .groupBy(sql`1`, t.checkAverages.series)
              .orderBy(sql`1`)
      for (const row of rows) {
        const at = Number(row.at)
        const list = points.get(row.series)!
        const last = lastOf.get(row.series)
        // The last point stands for its whole slot, which is longer in a coarser level.
        if (last && at - last.at > Math.max(MIN_BREAK, last.slot + 2 * slot)) {
          list.push([(last.at + 1) * 1000, null, null, null])
        }
        list.push([at * 1000, round(Number(row.avg)), round(Number(row.min)), round(Number(row.max))])
        lastOf.set(row.series, { at, slot })
      }
    }

    const result = new Map<string, Record<string, ReadonlyArray<SeriesPoint>>>()
    for (const s of series) {
      const list = points.get(s.id)!
      if (list.length === 0) continue
      result.set(s.componentId, { ...result.get(s.componentId), [s.key]: list })
    }
    return result
  })
}

/** Single checks of a component, newest first, each with what is still kept of it. */
export async function listChecks(
  store: Store,
  params: {
    readonly componentId: string
    readonly startMs: number
    readonly endMs: number
    readonly limit: number
  },
  nowMs: number = Date.now(),
): Promise<ReadonlyArray<CheckItem>> {
  await flushChecks(store)
  return store.transaction(async (tx) => {
    const { t } = store
    const { checksDays, statusesDays } = await getRetentionTx(tx, t)
    const valuesFrom = seconds(nowMs) - checksDays * DAY
    const statusesFrom = seconds(nowMs) - statusesDays * DAY
    const rows = await tx
      .select({
        t: t.checks.t,
        key: t.historySeries.key,
        value: t.checks.value,
        status: t.historyStatuses.slug,
      })
      .from(t.checks)
      .innerJoin(t.historySeries, eq(t.historySeries.id, t.checks.series))
      .leftJoin(t.historyStatuses, eq(t.historyStatuses.id, t.checks.status))
      .where(
        and(
          eq(t.historySeries.componentId, params.componentId),
          gte(t.checks.t, seconds(params.startMs)),
          lte(t.checks.t, seconds(params.endMs)),
          or(
            and(gte(t.checks.t, valuesFrom), isNotNull(t.checks.value)),
            and(gte(t.checks.t, statusesFrom), isNotNull(t.checks.status)),
          ),
        ),
      )
      .orderBy(desc(t.checks.t))
      .limit(params.limit)
    return rows.map((r) => ({
      at: Number(r.t) * 1000,
      key: r.key,
      value: Number(r.t) >= valuesFrom ? r.value : null,
      statusTags: Number(r.t) >= statusesFrom ? (r.status?.split('+') ?? []) : [],
    }))
  })
}

export async function readUsage(store: Store, nowMs: number): Promise<HistoryUsage> {
  await flushChecks(store)
  const { db, t } = store
  const week = new Date(nowMs - 7 * DAY * 1000).toISOString()
  const [recent] = await db
    .select({
      n: sql<number>`cast(count(*) as integer)`,
      first: min(t.componentHistory.createdAt),
    })
    .from(t.componentHistory)
    .where(gte(t.componentHistory.createdAt, week))
  const [recentChecks] = await db
    .select({ n: sql<number>`cast(count(*) as integer)` })
    .from(t.checks)
    .where(gte(t.checks.t, seconds(nowMs) - 3600))
  const [seriesCount] = await db
    .select({ n: sql<number>`cast(count(*) as integer)` })
    .from(t.historySeries)
    .where(ne(t.historySeries.key, ''))
  const recentDays = recent?.first ? (nowMs - Date.parse(recent.first)) / (DAY * 1000) : 1
  return {
    usedBytes: await store.dialect.usedBytes(),
    // As in the last hour.
    checksPerDay: 24 * Number(recentChecks?.n ?? 0),
    changesPerDay: Math.ceil(Number(recent?.n ?? 0) / Math.max(1, recentDays)),
    series: Number(seriesCount?.n ?? 0),
  }
}
