import { getDb, type AppDatabase } from '@/db/client'
import type { HistoryRetention } from '@/domain/retention'
import { flushChecks, getRetention, pruneHistory, rollUp, saveRetention } from './measurements'

const FLUSH_MS = 60_000
const PRUNE_MS = 60 * 60_000
const GLOBAL_KEY = '__blastmesh_history_maintenance__'

function compactHistory(db: AppDatabase, retention: HistoryRetention): void {
  const nowMs = Date.now()
  rollUp(db, retention, nowMs)
  pruneHistory(db, retention, nowMs)
}

/** New levels are averaged from the old ones before those are deleted. */
export function changeRetention(db: AppDatabase, retention: HistoryRetention): void {
  rollUp(db, getRetention(db), Date.now())
  saveRetention(db, retention)
  compactHistory(db, retention)
}

/** Writes the checks once a minute, averages finished periods, and deletes old rows once an hour. */
export function startHistoryMaintenance(): void {
  const g = globalThis as Record<string, unknown>
  if (g[GLOBAL_KEY]) return
  let prunedAt = 0
  const tick = () => {
    try {
      const db = getDb()
      const nowMs = Date.now()
      if (nowMs - prunedAt >= PRUNE_MS) {
        compactHistory(db, getRetention(db))
        prunedAt = nowMs
      } else {
        rollUp(db, getRetention(db), nowMs)
      }
    } catch (err) {
      console.error('[history] maintenance failed', err)
    }
  }
  const timer = setInterval(tick, FLUSH_MS)
  // The HTTP server keeps the process alive; the timer must not delay a shutdown.
  timer.unref()
  g[GLOBAL_KEY] = timer
  process.once('exit', () => {
    try {
      flushChecks(getDb())
    } catch {
      // The last minute of checks is lost.
    }
  })
  tick()
}
