import { eq, sql } from 'drizzle-orm'
import { Effect } from 'effect'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDatabase, type AppDatabase } from '@/db/client'
import { componentHistory, components } from '@/db/schema'
import { DEFAULT_RETENTION, type HistoryRetention } from '@/domain/retention'
import { changeRetention } from './history-maintenance'
import {
  flushChecks,
  getRetention,
  listChecks,
  pruneHistory,
  readSeries,
  recordCheck,
  rollUp,
  saveRetention,
} from './measurements'
import { makeSqliteRepo } from './repo'

const KEY = 'probe.result.latency_ms'
const MIN = 60_000
const DAY = 24 * 60 * MIN
const START = Date.parse('2026-06-01T00:00:00Z')

let db: AppDatabase
let id: string

beforeEach(() => {
  db = createDatabase(':memory:', { runSeed: true }).db
  id = db.select().from(components).get()!.id
})

/** One check every 30 seconds; the value is the number of the hour. */
function check(fromMs: number, toMs: number, value = (ms: number) => Math.floor((ms - START) / (60 * MIN))) {
  for (let ms = fromMs; ms < toMs; ms += MIN / 2) {
    recordCheck(db, { componentId: id, values: [[KEY, value(ms)]], statusSlugs: ['probe.status.up'] }, ms)
  }
  flushChecks(db)
}

function compact(nowMs: number, retention: HistoryRetention = DEFAULT_RETENTION) {
  rollUp(db, retention, nowMs)
  pruneHistory(db, retention, nowMs)
}

let clock = START
const series = (startMs: number, endMs: number) =>
  readSeries(db, { componentIds: [id], keys: [KEY], startMs, endMs }, clock).get(id)?.[KEY] ?? []

const rowsOf = (step: number) =>
  db.all<{ t: number; n: number; sum: number; min: number; max: number }>(
    sql`SELECT t, n, sum, min, max FROM check_averages WHERE step = ${step} ORDER BY t`,
  )

describe('history of checks', () => {
  it('keeps every check with its status, then only averages', () => {
    for (let day = 0; day < 4; day++) {
      check(START + day * DAY, START + (day + 1) * DAY)
      compact(START + (day + 1) * DAY)
    }
    const now = START + 4 * DAY
    const recent = { componentId: id, endMs: now, limit: 10_000 }
    expect(listChecks(db, { ...recent, startMs: now - DAY }, now)).toHaveLength(2880)
    expect(listChecks(db, { ...recent, startMs: now - DAY }, now)[0]).toEqual({
      at: now - MIN / 2,
      key: KEY,
      value: 95,
      statusTags: ['probe.status.up'],
    })
    expect(listChecks(db, { ...recent, startMs: START, endMs: START + DAY }, now)).toEqual([])

    expect(rowsOf(300)).toHaveLength(4 * 288)
    expect(rowsOf(3600)[30]).toEqual({ t: START / 1000 + 30 * 3600, n: 120, sum: 30 * 120, min: 30, max: 30 })
    // Averages of averages weigh every check the same.
    expect(rowsOf(86_400).map((r) => [r.n, r.sum / r.n, r.min, r.max])).toEqual([
      [2880, 11.5, 0, 23],
      [2880, 35.5, 24, 47],
      [2880, 59.5, 48, 71],
      [2880, 83.5, 72, 95],
    ])
  })

  it.each([
    [1, 3],
    [3, 1],
  ])('keeps measurements for %i and statuses for %i days', (checksDays, statusesDays) => {
    const now = START + 5 * DAY
    for (let ms = START; ms < now; ms += 60 * MIN) {
      recordCheck(db, { componentId: id, values: [[KEY, 8]], statusSlugs: ['probe.status.up'] }, ms)
    }
    const retention = { ...DEFAULT_RETENTION, checksDays, statusesDays }
    saveRetention(db, retention)
    compact(now, retention)
    const kept = listChecks(db, { componentId: id, startMs: START, endMs: now, limit: 999 }, now)
    expect(kept).toHaveLength(3 * 24)
    // Expired, but not deleted yet.
    const later = now + 2 * DAY + 60 * MIN
    const range = { componentId: id, startMs: START, endMs: later, limit: 999 }
    expect(listChecks(db, range, later)).toHaveLength(23)
    expect(kept.filter((c) => c.value !== null)).toHaveLength(checksDays * 24)
    expect(kept.filter((c) => c.statusTags.length > 0)).toHaveLength(statusesDays * 24)
    expect(rowsOf(3600)).toHaveLength(5 * 24)
  })

  it('averages a period once, after it has ended', () => {
    check(START, START + 7 * MIN, () => 10)
    compact(START + 7 * MIN)
    expect(rowsOf(300).map((r) => r.n)).toEqual([10])
    check(START + 7 * MIN, START + 10 * MIN, () => 20)
    compact(START + 10 * MIN)
    compact(START + 10 * MIN)
    expect(rowsOf(300).map((r) => [r.n, r.sum])).toEqual([
      [10, 100],
      [10, 40 + 120],
    ])
  })

  it('draws one line from all levels, with breaks where nothing was measured', () => {
    check(START, START + 20 * DAY)
    compact(START + 20 * DAY)
    check(START + 20 * DAY + 120 * MIN, START + 20 * DAY + 180 * MIN)
    const now = START + 20 * DAY + 180 * MIN
    compact(now)
    clock = now

    const all = series(START, now)
    expect(all.length).toBeLessThan(400)
    expect(all[0]![0]).toBe(START)
    expect(all.at(-1)![1]).toBe(482)
    const times = all.map(([at]) => at)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(new Set(times).size).toBe(times.length)

    const day = series(now - 6 * 60 * MIN, now)
    expect(day.filter(([, v]) => v === null)).toHaveLength(1)
    // No break where hours pass into 5 minutes.
    const seam = START + 6 * DAY + 180 * MIN
    expect(series(seam - DAY / 2, seam + DAY / 2).filter(([, v]) => v === null)).toEqual([])
    // Long ago only the hours are left.
    expect(series(START + DAY, START + DAY + 180 * MIN).map(([, v]) => v)).toEqual([24, 25, 26, 27])
  })

  it('keeps a failed check without counting it as a measurement', () => {
    recordCheck(db, { componentId: id, values: [[KEY, null]], statusSlugs: ['probe.status.down'] }, START)
    recordCheck(db, { componentId: id, values: [], statusSlugs: ['probe.status.up'] }, START + 1000)
    compact(START + 10 * MIN)
    expect(rowsOf(300)).toEqual([])
    const listed = listChecks(db, { componentId: id, startMs: START, endMs: START + MIN, limit: 9 }, START)
    expect(listed.map((c) => [c.key, c.value, c.statusTags])).toEqual([
      ['', null, ['probe.status.up']],
      [KEY, null, ['probe.status.down']],
    ])
  })

  it('fills a new level from the old ones before they go', () => {
    const now = Math.floor(Date.now() / DAY) * DAY
    check(now - 10 * DAY, now, () => 7)
    compact(now)
    const next: HistoryRetention = {
      checksDays: 1,
      statusesDays: 1,
      tiers: [
        { stepMinutes: 10, keepDays: 30 },
        { stepMinutes: 120, keepDays: 200 },
      ],
      changesDays: 30,
    }
    changeRetention(db, next)
    expect(getRetention(db)).toEqual(next)
    expect(db.all(sql`SELECT DISTINCT step FROM check_averages`)).toEqual([{ step: 600 }, { step: 7200 }])
    // Checks reach back two days; the averages of 5 minutes reach back all ten.
    expect(rowsOf(600).length).toBeGreaterThanOrEqual(1440)
    expect(rowsOf(600).every((r) => r.n === 20)).toBe(true)
    expect(() => changeRetention(db, { ...next, tiers: [] })).toThrow('at least one')
  })

  it('uses the freed space again instead of growing', () => {
    const size = () => db.get<{ page_count: number }>(sql`PRAGMA page_count`).page_count
    const sizes: Array<number> = []
    for (let day = 0; day < 12; day++) {
      check(START + day * DAY, START + (day + 1) * DAY)
      compact(START + (day + 1) * DAY, {
        ...DEFAULT_RETENTION,
        checksDays: 2,
        tiers: [{ stepMinutes: 5, keepDays: 3 }],
      })
      sizes.push(size())
    }
    expect(sizes.at(-1)! - sizes[4]!).toBeLessThanOrEqual(2)
  })
})

it('keeps changes by age and remembers since when it knows', async () => {
  const repo = makeSqliteRepo(db)
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  const record = (key: string, tagsAdded: ReadonlyArray<string> = []) =>
    run(
      repo.recordComponentHistory({
        componentId: id,
        kind: 'probe',
        actor: 'probe',
        tagsAdded,
        tagsRemoved: [],
        fieldChanges: [{ key, before: 1, after: 2 }],
      }),
    )
  await record(KEY)
  await record('probe.result.checked_at')
  expect(await run(repo.listComponentHistory(id))).toEqual([])

  await record('probe.result.http_status')
  const old = new Date(Date.now() - 400 * DAY).toISOString()
  db.update(componentHistory).set({ createdAt: old }).run()
  db.update(components).set({ historyFrom: old }).where(eq(components.id, id)).run()
  await record(KEY, ['probe-down'])
  pruneHistory(db, DEFAULT_RETENTION, Date.now())

  const { entries, recordedFrom } = await run(repo.listHistoryOfComponents([id], null))
  expect(entries.map((e) => [e.tagsAdded, e.fieldChanges])).toEqual([[['probe-down'], []]])
  const unchanged = db.select().from(components).all().find((c) => c.id !== id)!
  expect((await run(repo.listHistoryOfComponents([unchanged.id], null))).recordedFrom.get(unchanged.id)).toBe(unchanged.createdAt)
  const knownDays = (Date.now() - Date.parse(recordedFrom.get(id)!)) / DAY
  expect(Math.round(knownDays)).toBe(DEFAULT_RETENTION.changesDays)
})
