import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { asc, eq } from 'drizzle-orm'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createStore, type Store } from '@/db/client'
import { backgroundJobs, checkAverages, componentHistory, components } from '@/db/schema'
import { createTestStore, type TestStore } from '@/db/test-store'
import { DEFAULT_RETENTION, type HistoryRetention } from '@/domain/retention'
import { changeRetention, runMaintenanceTick } from './history-maintenance'
import {
  flushChecks,
  getRetention,
  listChecksTx,
  pruneHistoryTx,
  queueCheck,
  readSeriesTx,
  rollUpTx,
  withAllChecks,
} from './measurements'
import { makeRepo } from './repo'

const KEY = 'probe.result.latency_ms'
const MIN = 60_000
const DAY = 24 * 60 * MIN
const START = Date.parse('2026-06-01T00:00:00Z')

let testStore: TestStore
let store: Store
let id: string

beforeEach(async () => {
  testStore = await createTestStore({ runSeed: true })
  store = testStore.store
  const [first] = await store.db.select().from(components).limit(1)
  id = first!.id
})

afterEach(() => {
  testStore.cleanup()
})

/** One check every 30 seconds; the value is the number of the hour. */
async function check(
  fromMs: number,
  toMs: number,
  value = (ms: number) => Math.floor((ms - START) / (60 * MIN)),
) {
  for (let ms = fromMs; ms < toMs; ms += MIN / 2) {
    queueCheck(
      { componentId: id, values: [[KEY, value(ms)]], statusSlugs: ['probe.status.up'] },
      ms,
    )
  }
  await flushChecks(store)
}

async function compact(
  nowMs: number,
  retention: HistoryRetention = DEFAULT_RETENTION,
  target: Store = store,
) {
  await flushChecks(target)
  await target.transaction(async (tx) => {
    await rollUpTx(tx, target.t, retention, nowMs)
    await pruneHistoryTx(tx, target.t, retention, nowMs)
  })
}

const listChecks = (params: Parameters<typeof listChecksTx>[2], nowMs: number) =>
  withAllChecks(store, (tx) => listChecksTx(tx, store.t, params, nowMs))

let clock = START
const series = async (startMs: number, endMs: number) => {
  const params = { componentIds: [id], keys: [KEY], startMs, endMs }
  const found = await withAllChecks(store, (tx) => readSeriesTx(tx, store.t, params, clock))
  return found.get(id)?.[KEY] ?? []
}

const rowsOf = (step: number) =>
  store.db
    .select({
      t: checkAverages.t,
      n: checkAverages.n,
      sum: checkAverages.sum,
      min: checkAverages.min,
      max: checkAverages.max,
    })
    .from(checkAverages)
    .where(eq(checkAverages.step, step))
    .orderBy(asc(checkAverages.t))

describe('history of checks', () => {
  it('keeps every check with its status, then only averages', async () => {
    for (let day = 0; day < 4; day++) {
      await check(START + day * DAY, START + (day + 1) * DAY)
      await compact(START + (day + 1) * DAY)
    }
    const now = START + 4 * DAY
    const recent = { componentId: id, endMs: now, limit: 10_000 }
    const lastDay = await listChecks({ ...recent, startMs: now - DAY }, now)
    expect(lastDay).toHaveLength(2880)
    expect(lastDay[0]).toEqual({
      at: now - MIN / 2,
      key: KEY,
      value: 95,
      statusTags: ['probe.status.up'],
    })
    expect(await listChecks({ ...recent, startMs: START, endMs: START + DAY }, now)).toEqual(
      [],
    )

    expect(await rowsOf(300)).toHaveLength(4 * 288)
    expect((await rowsOf(3600))[30]).toEqual({
      t: START / 1000 + 30 * 3600,
      n: 120,
      sum: 30 * 120,
      min: 30,
      max: 30,
    })
    // Averages of averages weigh every check the same.
    expect((await rowsOf(86_400)).map((r) => [r.n, r.sum / r.n, r.min, r.max])).toEqual([
      [2880, 11.5, 0, 23],
      [2880, 35.5, 24, 47],
      [2880, 59.5, 48, 71],
      [2880, 83.5, 72, 95],
    ])
  })

  it.each([
    [1, 3],
    [3, 1],
  ])('keeps measurements for %i and statuses for %i days', async (checksDays, statusesDays) => {
    const now = START + 5 * DAY
    for (let ms = START; ms < now; ms += 60 * MIN) {
      queueCheck(
        { componentId: id, values: [[KEY, 8]], statusSlugs: ['probe.status.up'] },
        ms,
      )
    }
    const retention = { ...DEFAULT_RETENTION, checksDays, statusesDays }
    await changeRetention(store, retention, now)
    const kept = await listChecks({ componentId: id, startMs: START, endMs: now, limit: 999 }, now)
    expect(kept).toHaveLength(3 * 24)
    // Expired, but not deleted yet.
    const later = now + 2 * DAY + 60 * MIN
    const range = { componentId: id, startMs: START, endMs: later, limit: 999 }
    expect(await listChecks(range, later)).toHaveLength(23)
    expect(kept.filter((c) => c.value !== null)).toHaveLength(checksDays * 24)
    expect(kept.filter((c) => c.statusTags.length > 0)).toHaveLength(statusesDays * 24)
    expect(await rowsOf(3600)).toHaveLength(5 * 24)
  })

  it('averages a period once, after it has ended', async () => {
    await check(START, START + 7 * MIN, () => 10)
    await compact(START + 7 * MIN)
    expect((await rowsOf(300)).map((r) => r.n)).toEqual([10])
    await check(START + 7 * MIN, START + 10 * MIN, () => 20)
    await compact(START + 10 * MIN)
    await compact(START + 10 * MIN)
    expect((await rowsOf(300)).map((r) => [r.n, r.sum])).toEqual([
      [10, 100],
      [10, 40 + 120],
    ])
  })

  it('draws one line from all levels, with breaks where nothing was measured', async () => {
    await check(START, START + 20 * DAY)
    await compact(START + 20 * DAY)
    await check(START + 20 * DAY + 120 * MIN, START + 20 * DAY + 180 * MIN)
    const now = START + 20 * DAY + 180 * MIN
    await compact(now)
    clock = now

    const all = await series(START, now)
    expect(all.length).toBeLessThan(400)
    expect(all[0]![0]).toBe(START)
    expect(all.at(-1)![1]).toBe(482)
    const times = all.map(([at]) => at)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(new Set(times).size).toBe(times.length)

    const day = await series(now - 6 * 60 * MIN, now)
    expect(day.filter(([, v]) => v === null)).toHaveLength(1)
    // No break where hours pass into 5 minutes.
    const seam = START + 6 * DAY + 180 * MIN
    expect((await series(seam - DAY / 2, seam + DAY / 2)).filter(([, v]) => v === null)).toEqual([])
    // Long ago only the hours are left.
    expect((await series(START + DAY, START + DAY + 180 * MIN)).map(([, v]) => v)).toEqual([
      24, 25, 26, 27,
    ])
  })

  it('keeps a failed check without counting it as a measurement', async () => {
    queueCheck(
      { componentId: id, values: [[KEY, null]], statusSlugs: ['probe.status.down'] },
      START,
    )
    queueCheck({ componentId: id, values: [], statusSlugs: ['probe.status.up'] }, START + 1000)
    await compact(START + 10 * MIN)
    expect(await rowsOf(300)).toEqual([])
    const listed = await listChecks(
      { componentId: id, startMs: START, endMs: START + MIN, limit: 9 },
      START,
    )
    expect(listed.map((c) => [c.key, c.value, c.statusTags])).toEqual([
      ['', null, ['probe.status.up']],
      [KEY, null, ['probe.status.down']],
    ])
  })

  it('fills a new level from the old ones before they go', async () => {
    const now = Math.floor(Date.now() / DAY) * DAY
    await check(now - 10 * DAY, now, () => 7)
    await compact(now)
    const next: HistoryRetention = {
      checksDays: 1,
      statusesDays: 1,
      tiers: [
        { stepMinutes: 10, keepDays: 30 },
        { stepMinutes: 120, keepDays: 200 },
      ],
      changesDays: 30,
    }
    await changeRetention(store, next)
    expect(await getRetention(store)).toEqual(next)
    expect(
      await store.db
        .selectDistinct({ step: checkAverages.step })
        .from(checkAverages)
        .orderBy(asc(checkAverages.step)),
    ).toEqual([{ step: 600 }, { step: 7200 }])
    // Checks reach back two days; the averages of 5 minutes reach back all ten.
    const rows600 = await rowsOf(600)
    expect(rows600.length).toBeGreaterThanOrEqual(1440)
    expect(rows600.every((r) => r.n === 20)).toBe(true)
    await expect(changeRetention(store, { ...next, tiers: [] })).rejects.toThrow('at least one')
  })

  it('does not lose new averages when maintenance tick overlaps with changeRetention', async () => {
    const now = START + 3 * DAY
    const clocked = await createTestStore({ runSeed: true, now: () => now + 2 * MIN })
    try {
      const s = clocked.store
      const [first] = await s.db.select().from(components).limit(1)
      const compId = first!.id
      for (let ms = START; ms < now; ms += MIN / 2) {
        queueCheck(
          { componentId: compId, values: [[KEY, 7]], statusSlugs: ['probe.status.up'] },
          ms,
        )
      }
      await compact(now, DEFAULT_RETENTION, s)

      const next: HistoryRetention = {
        checksDays: 1,
        statusesDays: 1,
        tiers: [
          { stepMinutes: 10, keepDays: 30 },
          { stepMinutes: 120, keepDays: 200 },
        ],
        changesDays: 30,
      }

      // Hold the writer queue while both tick and changeRetention start so any retention read
      // performed outside the transaction sees the old setting before changeRetention commits.
      let releaseHold!: () => void
      const holdGate = new Promise<void>((r) => {
        releaseHold = r
      })
      let holdStarted!: () => void
      const started = new Promise<void>((r) => {
        holdStarted = r
      })
      const hold = s.transaction(async () => {
        holdStarted()
        await holdGate
      })
      await started

      const changePromise = changeRetention(s, next, now)
      // The change is queued first, so a tick that read the setting too early would prune its averages.
      await new Promise((r) => setTimeout(r, 10))
      const tickPromise = runMaintenanceTick(s)
      releaseHold()
      await Promise.all([hold, tickPromise, changePromise])

      expect(await getRetention(s)).toEqual(next)
      expect(
        await s.db
          .selectDistinct({ step: checkAverages.step })
          .from(checkAverages)
          .orderBy(asc(checkAverages.step)),
      ).toEqual([{ step: 600 }, { step: 7200 }])
      expect(
        (
          await s.db
            .select()
            .from(checkAverages)
            .where(eq(checkAverages.step, 600))
        ).length,
      ).toBeGreaterThanOrEqual(432)
    } finally {
      clocked.cleanup()
    }
  })

  it('waits two minutes before averaging, includes late checks, runs once across processes, and rolls back failures', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-hist-rounds-'))
    const dbPath = path.join(dir, 'hist.db')
    let now = START + 6 * MIN
    const storeA = await createStore(dbPath, { runSeed: true, now: () => now })
    const storeB = await createStore(dbPath, { runSeed: false, now: () => now })
    try {
      const [first] = await storeA.db.select().from(components).limit(1)
      const compId = first!.id

      // Earlier finished periods so 5-minute averages already exist (proves readSeriesTx bridges the lag).
      for (let ms = START - 10 * MIN; ms < START; ms += MIN / 2) {
        queueCheck(
          { componentId: compId, values: [[KEY, 5]], statusSlugs: ['probe.status.up'] },
          ms,
        )
      }
      await flushChecks(storeA)
      await storeA.transaction((tx) => rollUpTx(tx, storeA.t, DEFAULT_RETENTION, START))

      // Process A writes checks in [START, START + 4 min).
      for (let ms = START; ms < START + 4 * MIN; ms += MIN / 2) {
        queueCheck(
          { componentId: compId, values: [[KEY, 10]], statusSlugs: ['probe.status.up'] },
          ms,
        )
      }
      await flushChecks(storeA)

      // At START + 6 min, [START, START + 5 min) ended only 1 min ago: must NOT be averaged yet.
      await runMaintenanceTick(storeA)
      const beforeLag = await storeA.db
        .select()
        .from(checkAverages)
        .where(eq(checkAverages.step, 300))
        .orderBy(asc(checkAverages.t))
      expect(beforeLag.map((r) => r.t)).toEqual([START / 1000 - 600, START / 1000 - 300])

      // Meanwhile, reading history across the lag window has no gap.
      const readGapless = await withAllChecks(storeA, (tx) =>
        readSeriesTx(
          tx,
          storeA.t,
          {
            componentIds: [compId],
            keys: [KEY],
            startMs: START - 10 * MIN,
            endMs: START + 6 * MIN,
          },
          now,
        ),
      )
      const pts = readGapless.get(compId)?.[KEY] ?? []
      expect(pts.some(([, v]) => v === null)).toBe(false)
      expect(pts.some(([at]) => at >= START && at < START + 5 * MIN)).toBe(true)

      // Process B writes a late check inside [START, START + 5 min) at 4m30s.
      queueCheck(
        { componentId: compId, values: [[KEY, 90]], statusSlugs: ['probe.status.up'] },
        START + 4.5 * MIN,
      )
      await flushChecks(storeB)

      // Advance to START + 7 min (2 min past period end).
      now = START + 7 * MIN

      // A failing maintenance transaction rolls back its round so it stays due.
      const failingStore: Store = {
        ...storeA,
        transaction: (f) =>
          storeA.transaction(async (tx) => {
            await f(tx)
            throw new Error('disk full')
          }),
      }
      await expect(runMaintenanceTick(failingStore)).rejects.toThrow('disk full')
      const [jobAfterFail] = await storeA.db
        .select()
        .from(backgroundJobs)
        .where(eq(backgroundJobs.name, 'history'))
      expect(jobAfterFail?.run).toBe(1)

      // Now both processes tick together at START + 7 min: only one wins the round, and the
      // averaged period includes Process B's late check (8 checks of 10 + 1 late check of 90).
      await Promise.all([runMaintenanceTick(storeA), runMaintenanceTick(storeB)])
      const jobs = await storeA.db.select().from(backgroundJobs).orderBy(asc(backgroundJobs.name))
      expect(jobs.find((j) => j.name === 'history')?.run).toBe(2)
      expect(jobs.find((j) => j.name === 'history-prune')?.run).toBe(1)

      const avg = (
        await storeA.db
          .select()
          .from(checkAverages)
          .where(eq(checkAverages.step, 300))
          .orderBy(asc(checkAverages.t))
      ).find((r) => r.t === START / 1000)
      expect(avg).toMatchObject({ n: 9, sum: 170, min: 10, max: 90 })
    } finally {
      storeB.close()
      storeA.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('uses the freed space again instead of growing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-pages-'))
    const dbPath = path.join(dir, 'pages.db')
    const fileStore = await createStore(dbPath, { runSeed: true })
    const inspect = new Database(dbPath, { readonly: true })
    try {
      const [first] = await fileStore.db.select().from(components).limit(1)
      const compId = first!.id
      const size = () => inspect.pragma('page_count', { simple: true }) as number
      const sizes: Array<number> = []
      for (let day = 0; day < 12; day++) {
        for (let ms = START + day * DAY; ms < START + (day + 1) * DAY; ms += MIN / 2) {
          queueCheck(
            {
              componentId: compId,
              values: [[KEY, Math.floor((ms - START) / (60 * MIN))]],
              statusSlugs: ['probe.status.up'],
            },
            ms,
          )
        }
        const retention = {
          ...DEFAULT_RETENTION,
          checksDays: 2,
          tiers: [{ stepMinutes: 5, keepDays: 3 }],
        }
        await compact(START + (day + 1) * DAY, retention, fileStore)
        sizes.push(size())
      }
      expect(sizes.at(-1)! - sizes[4]!).toBeLessThanOrEqual(2)
    } finally {
      inspect.close()
      fileStore.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

it('keeps changes by age and remembers since when it knows', async () => {
  const repo = makeRepo(store)
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  let value = 0
  const record = (key: string, newTags: ReadonlyArray<string> = []) =>
    run(
      repo.changeComponent({ id }, ({ component }) => ({
        newTags: newTags.map((slug) => ({
          scope: 'node' as const,
          slug,
          name: slug,
          description: '',
          color: null,
          lineWidth: null,
          lineStyle: null,
          animationType: null,
          computedRule: null,
        })),
        customFields: { ...component.customFields, [key]: ++value },
        history: { actor: 'probe', probe: true },
      })),
    )
  await record(KEY)
  await record('probe.result.checked_at')
  expect(await run(repo.listComponentHistory({ id }))).toEqual([])

  await record('probe.result.http_status')
  const old = new Date(Date.now() - 400 * DAY).toISOString()
  await store.transaction(async (tx) => {
    await tx.update(componentHistory).set({ createdAt: old })
    await tx.update(components).set({ historyFrom: old }).where(eq(components.id, id))
  })
  await record(KEY, ['probe-down'])
  await store.transaction((tx) => pruneHistoryTx(tx, store.t, DEFAULT_RETENTION, Date.now()))

  const historyOf = (componentId: string) =>
    run(
      repo.getNodeHistory({ componentId, period: { startMs: null, endMs: null }, checksLimit: 1 }),
    )
  const { entries, recordedFrom } = await historyOf(id)
  expect(entries.map((e) => [e.tagsAdded, e.fieldChanges])).toEqual([[['probe-down'], []]])
  const unchanged = (await store.db.select().from(components)).find((c) => c.id !== id)!
  expect((await historyOf(unchanged.id)).recordedFrom).toBe(unchanged.createdAt)
  const knownDays = (Date.now() - Date.parse(recordedFrom)) / DAY
  expect(Math.round(knownDays)).toBe(DEFAULT_RETENTION.changesDays)
})
