import { getStore, resolveDatabaseConfig, type DatabaseConfig, type Store } from '@/db/client'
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
const POSTGRES_FLUSH_MS = 5_000
const PRUNE_MS = 60 * 60_000
/** A period is averaged only once, and other processes write their checks up to a minute late. */
const ROLLUP_LAG_MS = 2 * 60_000
const HISTORY_JOB = 'history'
const HISTORY_PRUNE_JOB = 'history-prune'
const GLOBAL_KEY = '__blastmesh_history_maintenance__'

interface MaintenanceTimers {
  maintenance: ReturnType<typeof setInterval>
  flush: ReturnType<typeof setInterval> | null
}

/** How often a process writes its waiting checks: every 5 s on PostgreSQL, once a minute on SQLite. */
export function checkFlushIntervalMs(kind: DatabaseConfig['kind']): number {
  return kind === 'postgresql' ? POSTGRES_FLUSH_MS : FLUSH_MS
}

/** New levels are averaged from the old ones before those are deleted, all up to the same time. */
export async function changeRetention(
  store: Store,
  retention: HistoryRetention,
): Promise<void> {
  const problem = findRetentionProblem(retention)
  if (problem) throw new Error(problem)
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const upToMs = (await store.dialect.now(tx)) - ROLLUP_LAG_MS
    const previous = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, previous, upToMs)
    await rollUpTx(tx, store.t, retention, upToMs)
    await saveRetentionTx(tx, store.t, retention)
    await pruneHistoryTx(tx, store.t, retention, upToMs)
  })
}

/**
 * Averages finished periods and once an hour deletes old rows, in one process at a time. Each
 * process writes its own checks before, in a transaction of their own, so that a failure here does
 * not keep them in memory. A failure also undoes the start of the round, so the next tick retries.
 */
export async function runMaintenanceTick(store: Store): Promise<void> {
  await flushChecks(store)
  await store.transaction(async (tx) => {
    const historyRound = await startRoundTx(tx, store, HISTORY_JOB, FLUSH_MS)
    if (!historyRound) return
    const upToMs = historyRound.nowMs - ROLLUP_LAG_MS
    const retention = await getRetentionTx(tx, store.t)
    await rollUpTx(tx, store.t, retention, upToMs)
    const pruneRound = await startRoundTx(tx, store, HISTORY_PRUNE_JOB, PRUNE_MS)
    if (pruneRound) {
      await pruneHistoryTx(tx, store.t, retention, upToMs)
      await finishRoundTx(tx, store, pruneRound)
    }
    await finishRoundTx(tx, store, historyRound)
  })
}

/**
 * Writes waiting checks (every 5 s on PostgreSQL, once a minute on SQLite), averages finished
 * periods, and deletes old rows once an hour.
 */
export function startHistoryMaintenance(
  kind: DatabaseConfig['kind'] = resolveDatabaseConfig().kind,
): void {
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
  const maintenance = setInterval(() => void tick(), FLUSH_MS)
  // The HTTP server keeps the process alive; the timers must not delay a shutdown.
  maintenance.unref()

  let flush: ReturnType<typeof setInterval> | null = null
  const flushInterval = checkFlushIntervalMs(kind)
  if (flushInterval < FLUSH_MS) {
    let flushing = false
    const flushTick = async () => {
      if (flushing || !hasPendingChecks()) return
      flushing = true
      try {
        await flushChecks(await getStore())
      } catch (err) {
        console.error('[history] check flush failed', err)
      } finally {
        flushing = false
      }
    }
    flush = setInterval(() => void flushTick(), flushInterval)
    flush.unref()
  }

  g[GLOBAL_KEY] = { maintenance, flush } satisfies MaintenanceTimers
  void tick()
}

export function stopHistoryMaintenance(): void {
  const g = globalThis as Record<string, unknown>
  const timers = g[GLOBAL_KEY] as MaintenanceTimers | undefined
  if (!timers) return
  clearInterval(timers.maintenance)
  if (timers.flush) clearInterval(timers.flush)
  delete g[GLOBAL_KEY]
}
