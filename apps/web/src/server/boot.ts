import {
  getOpenedStore,
  getStore,
  onStoreOpen,
  validateStartupConfig,
  type DatabaseConfig,
} from '@/db/client'
import { startAlertEngine, stopAlertEngine } from './alerts/engine'
import { startHistoryMaintenance, stopHistoryMaintenance } from './history-maintenance'
import { flushChecks, hasPendingChecks } from './measurements'
import {
  attachLiveUpdates,
  closeRealtimeStreams,
  stopScheduleTicker,
} from './realtime'

const BOOT_RETRY_INITIAL_MS = 500
const BOOT_RETRY_MAX_MS = 5_000
const GLOBAL_BOOT_KEY = '__blastmesh_boot__'

interface BootState {
  shuttingDown: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
}

/**
 * Ensures the cross-replica listener comes up once the store opens, including when
 * the database is temporarily unavailable at startup.
 */
function startLiveUpdates(state: BootState): void {
  let attached = false
  const attach = (store: Awaited<ReturnType<typeof getStore>>) => {
    if (attached || state.shuttingDown) return
    attached = true
    if (state.retryTimer) {
      clearTimeout(state.retryTimer)
      state.retryTimer = null
    }
    if (store.liveUpdates) {
      attachLiveUpdates(store.liveUpdates)
    }
  }
  onStoreOpen(attach)

  let attempt = 0
  const tryOpen = () => {
    if (attached || state.shuttingDown) return
    void getStore()
      .then(attach)
      .catch(() => {
        if (attached || state.shuttingDown) return
        const delay = Math.min(
          BOOT_RETRY_MAX_MS,
          BOOT_RETRY_INITIAL_MS * 2 ** Math.min(attempt, 4),
        )
        attempt++
        state.retryTimer = setTimeout(() => {
          state.retryTimer = null
          tryOpen()
        }, delay)
        state.retryTimer.unref()
      })
  }
  tryOpen()
}

function registerShutdown(state: BootState): void {
  const stopBackground = () => {
    if (state.shuttingDown) return
    state.shuttingDown = true
    if (state.retryTimer) {
      clearTimeout(state.retryTimer)
      state.retryTimer = null
    }
    stopAlertEngine()
    stopHistoryMaintenance()
    stopScheduleTicker()
    closeRealtimeStreams()
    void getOpenedStore()
      .then((store) => store?.liveUpdates?.stop())
      .catch(() => {})
  }

  // Matches srvx's gracefulShutdownPlugin guard so we never trap SIGTERM when srvx does not.
  if (!process.env.CI && !process.env.TEST) {
    process.once('SIGTERM', stopBackground)
    process.once('SIGINT', stopBackground)
  }

  // Runs after srvx closes the HTTP server and in-flight work finishes: write last checks, then close store.
  process.once('beforeExit', () => {
    void (async () => {
      const store = await getOpenedStore()
      if (!store) return
      if (hasPendingChecks()) {
        try {
          await flushChecks(store)
        } catch (err) {
          console.error('[history] the last checks are lost', err)
        }
      }
      try {
        await store.close()
      } catch (err) {
        console.error('[db] failed to close store on exit', err)
      }
    })()
  })
}

/** Nitro plugin: background work starts with the server, not with the first visitor. */
export default function boot(): void {
  let config: DatabaseConfig
  try {
    config = validateStartupConfig()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }

  const g = globalThis as Record<string, unknown>
  if (g[GLOBAL_BOOT_KEY]) return
  const state: BootState = { shuttingDown: false, retryTimer: null }
  g[GLOBAL_BOOT_KEY] = state

  registerShutdown(state)
  if (config.kind === 'postgresql') {
    startLiveUpdates(state)
  }
  startHistoryMaintenance(config.kind)
  startAlertEngine()
}
