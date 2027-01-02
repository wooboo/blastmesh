import {
  getOpenedStore,
  getStore,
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

const BOOT_RETRY_MS = 1_000
const GLOBAL_BOOT_KEY = '__blastmesh_boot__'

interface BootState {
  shuttingDown: boolean
  retryTimer: ReturnType<typeof setTimeout> | null
}

/** Opens the store and listens for the other replicas, also when the database comes up later. */
function startLiveUpdates(state: BootState): void {
  const open = async () => {
    try {
      const store = await getStore()
      if (store.liveUpdates && !state.shuttingDown) attachLiveUpdates(store.liveUpdates)
    } catch {
      if (state.shuttingDown) return
      state.retryTimer = setTimeout(() => void open(), BOOT_RETRY_MS)
      state.retryTimer.unref()
    }
  }
  void open()
}

function registerShutdown(state: BootState): void {
  const stopBackground = () => {
    if (state.shuttingDown) return
    state.shuttingDown = true
    if (state.retryTimer) clearTimeout(state.retryTimer)
    stopAlertEngine()
    stopHistoryMaintenance()
    stopScheduleTicker()
    closeRealtimeStreams()
    // An open listener would keep the process alive, and beforeExit would never come.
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
