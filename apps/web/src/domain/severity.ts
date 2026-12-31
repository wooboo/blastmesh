/** Alert levels, the most serious first. */
export const ALERT_SEVERITIES = ['critical', 'warning', 'info'] as const
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number]

/** Node tag: an outage of the component is critical. Any other outage is a warning. */
export const CRITICAL_TAG = 'critical'

export const SEVERITY_LABELS: Readonly<Record<AlertSeverity, string>> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
}

export function parseSeverity(raw: unknown): AlertSeverity | null {
  return ALERT_SEVERITIES.find((s) => s === raw) ?? null
}

/** Sorts the most serious first. */
export function compareSeverity(a: AlertSeverity, b: AlertSeverity): number {
  return ALERT_SEVERITIES.indexOf(a) - ALERT_SEVERITIES.indexOf(b)
}

export function maxSeverity(
  severities: ReadonlyArray<AlertSeverity>,
): AlertSeverity {
  return [...severities].sort(compareSeverity)[0] ?? 'info'
}
