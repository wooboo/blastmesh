import { startAlertEngine } from './alerts/engine'
import { startHistoryMaintenance } from './history-maintenance'

/** Nitro plugin: background work starts with the server, not with the first visitor. */
export default function boot(): void {
  startHistoryMaintenance()
  startAlertEngine()
}
