import { getStore, type Store } from '@/db/client'
import { findRetentionProblem, type HistoryRetention } from '@/domain/retention'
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
const GLOBAL_KEY = '__blastmesh_history_maintenance__'

/** New levels are averaged from the old ones before those are deleted, all up to the same time. */
export async function changeRetention(
  store: Store,
  retention: HistoryRetention,
  nowMs: number = Date.now(),
): Promise<void> {
  const problem = findRetentionProblem(retention)
  if (problem) throw new Error(problem)
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const previous = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, previous, nowMs)
    await rollUpTx(tx, store.t, retention, nowMs)
    await saveRetentionTx(tx, store.t, retention)
    await pruneHistoryTx(tx, store.t, retention, nowMs)
  })
}

/**
 * Averages finished periods and optionally deletes old rows. The checks are written before, in a
 * transaction of their own, so that a failure here does not keep them in memory.
 */
export async function runMaintenanceTick(
  store: Store,
  nowMs: number,
  shouldPrune: boolean,
): Promise<void> {
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const retention = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, retention, nowMs)
    if (shouldPrune) {
      await pruneHistoryTx(tx, store.t, retention, nowMs)
    }
  })
}

/** Writes the checks once a minute, averages finished periods, and deletes old rows once an hour. */
export function startHistoryMaintenance(): void {
  const g = globalThis as Record<string, unknown>
  if (g[GLOBAL_KEY]) return
  let prunedAt = 0
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const store = await getStore()
      const nowMs = Date.now()
      const shouldPrune = nowMs - prunedAt >= PRUNE_MS
      await runMaintenanceTick(store, nowMs, shouldPrune)
      if (shouldPrune) prunedAt = nowMs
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
