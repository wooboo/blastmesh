import { Schema } from 'effect'

const MINUTES_PER_DAY = 24 * 60

export const RetentionTierSchema = Schema.Struct({
  /** One average for each period of this length. */
  stepMinutes: Schema.Int,
  keepDays: Schema.Int,
})
export type RetentionTier = typeof RetentionTierSchema.Type

export const HistoryRetentionSchema = Schema.Struct({
  /** How long the measurement of every single check is kept. */
  checksDays: Schema.Int,
  /** Finest first. Each is averaged from the one before it, the first from the checks. */
  tiers: Schema.Array(RetentionTierSchema),
  /** How long the status of every single check is kept; after that only its changes are. */
  statusesDays: Schema.Int,
  /** How long changes of tags and properties are kept. */
  changesDays: Schema.Int,
})
export type HistoryRetention = typeof HistoryRetentionSchema.Type

export const DEFAULT_RETENTION: HistoryRetention = {
  checksDays: 2,
  statusesDays: 2,
  tiers: [
    { stepMinutes: 5, keepDays: 14 },
    { stepMinutes: 60, keepDays: 90 },
    { stepMinutes: MINUTES_PER_DAY, keepDays: 365 },
  ],
  changesDays: 365,
}

/** Whole fractions of a day, so that every period starts at a round time. */
export const STEP_OPTIONS = [1, 5, 10, 15, 30, 60, 120, 180, 360, 720, MINUTES_PER_DAY]
export const MAX_CHECKS_DAYS = 90
export const MAX_KEEP_DAYS = 3650

export function formatStep(minutes: number): string {
  if (minutes === MINUTES_PER_DAY) return '1 day'
  if (minutes % 60 === 0) return minutes === 60 ? '1 hour' : `${minutes / 60} hours`
  return minutes === 1 ? '1 minute' : `${minutes} minutes`
}

/** What is wrong with the settings, or null. */
export function findRetentionProblem(retention: HistoryRetention): string | null {
  const { checksDays, statusesDays, tiers, changesDays } = retention
  const isDays = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max
  if (!isDays(checksDays, MAX_CHECKS_DAYS)) {
    return `Keep every measurement for 1 to ${MAX_CHECKS_DAYS} days.`
  }
  if (!isDays(statusesDays, MAX_CHECKS_DAYS)) {
    return `Keep every status for 1 to ${MAX_CHECKS_DAYS} days.`
  }
  if (!isDays(changesDays, MAX_KEEP_DAYS)) {
    return `Keep changes for 1 to ${MAX_KEEP_DAYS} days.`
  }
  if (changesDays < statusesDays) {
    return `Changes must be kept at least as long as every status (${statusesDays} days).`
  }
  if (tiers.length === 0) return 'Add at least one level of averages.'

  let finer: RetentionTier | null = null
  for (const tier of tiers) {
    const step = formatStep(tier.stepMinutes)
    if (!STEP_OPTIONS.includes(tier.stepMinutes)) return `An average of ${step} is not available.`
    if (!isDays(tier.keepDays, MAX_KEEP_DAYS)) {
      return `Keep averages of ${step} for 1 to ${MAX_KEEP_DAYS} days.`
    }
    if (finer && tier.stepMinutes <= finer.stepMinutes) {
      return 'Each level must average a longer period than the one before it.'
    }
    if (finer && tier.stepMinutes % finer.stepMinutes !== 0) {
      return `${step} cannot be averaged from ${formatStep(finer.stepMinutes)}: it is not a multiple of it.`
    }
    const sourceDays: number = finer?.keepDays ?? checksDays
    if (tier.keepDays <= sourceDays) {
      return `Averages of ${step} must be kept longer than ${finer ? `averages of ${formatStep(finer.stepMinutes)}` : 'every measurement'} (${sourceDays} days).`
    }
    // A period can be averaged only after it has ended, while all of it is still there.
    if (sourceDays * MINUTES_PER_DAY < 2 * tier.stepMinutes) {
      return `To average ${step}, keep the level before it for at least 2 days.`
    }
    finer = tier
  }
  return null
}

/** Settings that delete something the current ones would keep. */
export function listShortened(from: HistoryRetention, to: HistoryRetention): ReadonlyArray<string> {
  const steps = new Map(to.tiers.map((t) => [t.stepMinutes, t.keepDays]))
  return [
    ...(to.checksDays < from.checksDays ? [`measurements older than ${to.checksDays} days`] : []),
    ...(to.statusesDays < from.statusesDays
      ? [`statuses older than ${to.statusesDays} days, except their changes`]
      : []),
    ...from.tiers.flatMap((t) => {
      const keepDays = steps.get(t.stepMinutes)
      if (keepDays === undefined) return [`all averages of ${formatStep(t.stepMinutes)}`]
      return keepDays < t.keepDays
        ? [`averages of ${formatStep(t.stepMinutes)} older than ${keepDays} days`]
        : []
    }),
    ...(to.changesDays < from.changesDays ? [`changes older than ${to.changesDays} days`] : []),
  ]
}

/** Measured on a real database, indexes included. */
export const BYTES_PER_ROW = { check: 24, average: 26, change: 400 }

export interface HistoryUsage {
  /** Size of the whole database without free pages. */
  readonly usedBytes: number
  readonly checks: number
  readonly averages: ReadonlyArray<{ readonly stepMinutes: number; readonly rows: number }>
  readonly changes: number
  readonly checksPerDay: number
  readonly changesPerDay: number
  /** Measurements with their own average. */
  readonly series: number
}

/** Size of each part once the history has filled up. */
export function estimateSizes(retention: HistoryRetention, usage: HistoryUsage) {
  const checksOf = (days: number) => usage.checksPerDay * days * BYTES_PER_ROW.check
  const checks = checksOf(retention.checksDays)
  // A status shares the row of its measurement, so only the longer of the two takes space.
  const statuses = checksOf(Math.max(0, retention.statusesDays - retention.checksDays))
  const tiers = retention.tiers.map(
    (t) =>
      usage.series * (MINUTES_PER_DAY / t.stepMinutes) * t.keepDays * BYTES_PER_ROW.average,
  )
  const changes = usage.changesPerDay * retention.changesDays * BYTES_PER_ROW.change
  const total = tiers.reduce((a, b) => a + b, checks + statuses + changes)
  return { checks, statuses, tiers, changes, total }
}
