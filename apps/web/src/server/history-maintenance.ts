import { getStore, type Store } from '@/db/client'
import { findRetentionProblem, type HistoryRetention } from '@/domain/retention'
import { finishRoundTx, startRoundTx } from './jobs'
import {
  flushChecks,
  getRetentionTx,
  hasPendingChecks,
  pruneHistoryTx,
  rollUpTx,
  saveRetentionTx,
} from './measurements'

const FLUSH_MS = 60_000
const PRUNE_MS = 60 * 60_000
const ROLLUP_LAG_MS = 2 * 60_000
const HISTORY_JOB = 'history'
const HISTORY_PRUNE_JOB = 'history-prune'
const GLOBAL_KEY = '__blastmesh_history_maintenance__'

/** New levels are averaged from the old ones before those are deleted, all up to the same time. */
export async function changeRetention(
  store: Store,
  retention: HistoryRetention,
  nowMs?: number,
): Promise<void> {
  const problem = findRetentionProblem(retention)
  if (problem) throw new Error(problem)
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const atMs = nowMs ?? (await store.dialect.now(tx))
    const previous = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, previous, atMs)
    await rollUpTx(tx, store.t, retention, atMs)
    await saveRetentionTx(tx, store.t, retention)
    await pruneHistoryTx(tx, store.t, retention, atMs)
  })
}

/**
 * Flushes this process's checks in a transaction of their own, then claims the `history` round to
 * average finished periods and (once an hour, via `history-prune`) delete expired rows.
 */
export async function runMaintenanceTick(store: Store): Promise<void> {
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const historyRound = await startRoundTx(tx, store, HISTORY_JOB, FLUSH_MS)
    if (!historyRound) return
    // Averages wait two minutes because a period is averaged only once and other processes write
    // their checks late. Prune uses the same earlier time so nothing is deleted before it is averaged.
    const cutoffMs = historyRound.nowMs - ROLLUP_LAG_MS
    const retention = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, retention, cutoffMs)
    const pruneRound = await startRoundTx(tx, store, HISTORY_PRUNE_JOB, PRUNE_MS)
    if (pruneRound) {
      await pruneHistoryTx(tx, store.t, retention, cutoffMs)
      await finishRoundTx(tx, store, pruneRound)
    }
    await finishRoundTx(tx, store, historyRound)
  })
}

/** Writes the checks once a minute, averages finished periods, and deletes old rows once an hour. */
export function startHistoryMaintenance(): void {
  const g = globalThis as Record<string, unknown>
  if (g[GLOBAL_KEY]) return
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      await runMaintenanceTick(await getStore())
    } catch (err) {
      console.error('[history] maintenance failed', err)
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), FLUSH_MS)
  // The HTTP server keeps the process alive; the timer must not delay a shutdown.
  timer.unref()
  g[GLOBAL_KEY] = timer
  // Runs after srvx closes the HTTP server on SIGTERM, while async I/O can still finish.
  process.once('beforeExit', () => {
    if (!hasPendingChecks()) return
    void getStore()
      .then((store) => flushChecks(store))
      .catch((err) => {
        console.error('[history] the last minute of checks is lost', err)
      })
  })
  void tick()
}
