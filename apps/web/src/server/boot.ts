import { startAlertEngine } from './alerts/engine'

/** Nitro plugin: background work starts with the server, not with the first visitor. */
export default function boot(): void {
  startAlertEngine()
}
