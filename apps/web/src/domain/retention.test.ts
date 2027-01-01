import { expect, it } from 'vitest'
import { DEFAULT_RETENTION, findRetentionProblem, listShortened } from './retention'

const withTiers = (...tiers: ReadonlyArray<readonly [number, number]>) => ({
  ...DEFAULT_RETENTION,
  tiers: tiers.map(([stepMinutes, keepDays]) => ({ stepMinutes, keepDays })),
})

it('accepts the defaults and levels that build on each other', () => {
  expect(findRetentionProblem(DEFAULT_RETENTION)).toBeNull()
  expect(findRetentionProblem(withTiers([10, 7], [60, 100]))).toBeNull()
})

it('refuses levels that cannot be averaged from the one before', () => {
  expect(findRetentionProblem(withTiers())).toContain('at least one')
  expect(findRetentionProblem(withTiers([10, 7], [15, 90]))).toContain('not a multiple')
  expect(findRetentionProblem(withTiers([60, 7], [5, 90]))).toContain('longer period')
  expect(findRetentionProblem(withTiers([5, 90], [60, 90]))).toContain('kept longer')
  expect(findRetentionProblem(withTiers([5, Number.NaN]))).toContain('1 to')
  expect(findRetentionProblem({ ...DEFAULT_RETENTION, statusesDays: 30, changesDays: 20 })).toContain('as long as')
  expect(findRetentionProblem({ ...withTiers([1440, 90]), checksDays: 1 })).toContain('at least 2')
})

it('names what shorter settings delete', () => {
  expect(listShortened(DEFAULT_RETENTION, DEFAULT_RETENTION)).toEqual([])
  expect(
    listShortened(DEFAULT_RETENTION, { ...withTiers([10, 20], [60, 30]), changesDays: 400 }),
  ).toEqual(['all averages of 5 minutes', 'averages of 1 hour older than 30 days', 'all averages of 1 day'])
})
