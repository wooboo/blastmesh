import { validateStartupConfig } from '@/db/client'
import { startAlertEngine } from './alerts/engine'
import { startHistoryMaintenance } from './history-maintenance'

/** Nitro plugin: background work starts with the server, not with the first visitor. */
export default function boot(): void {
  try {
    validateStartupConfig()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
  startHistoryMaintenance()
  startAlertEngine()
}
