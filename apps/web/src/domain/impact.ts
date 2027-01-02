import { Schema } from 'effect'
import type { ImpactSeverity } from './schema'

export const DEPENDENCY_IMPACTS = ['hard', 'partial', 'performance', 'soft'] as const
export type DependencyImpact = (typeof DEPENDENCY_IMPACTS)[number]

export const DependencyImpactSchema = Schema.Literals(DEPENDENCY_IMPACTS)
export const DEFAULT_DEPENDENCY_IMPACT: DependencyImpact = 'partial'

export const DEPENDENCY_IMPACT_META: Readonly<
  Record<DependencyImpact, { readonly label: string; readonly description: string }>
> = {
  hard: { label: 'Hard', description: 'Target is down' },
  partial: { label: 'Partial', description: 'Target loses a part of its features' },
  performance: { label: 'Performance', description: 'Target works, but slower' },
  soft: { label: 'Soft', description: 'Target works normally, though fewer users may reach it' },
}

export function isDependencyImpact(value: unknown): value is DependencyImpact {
  return typeof value === 'string' && (DEPENDENCY_IMPACTS as ReadonlyArray<string>).includes(value)
}

/** Single propagation rule shared by the map and alerts. */
export function propagateImpact(
  incoming: ImpactSeverity,
  impact: DependencyImpact,
): ImpactSeverity | null {
  if (incoming === 'operational' || impact === 'soft') return null
  if (incoming === 'planned' || incoming === 'release') return incoming
  if (impact === 'hard') return incoming
  if (impact === 'partial') return incoming === 'outage' ? 'degraded' : incoming
  return 'delayed'
}

/** True when an upstream outage takes the target down too (suppresses alerts, carries maintenance). */
export function impactSuppressesOutage(impact: DependencyImpact): boolean {
  return propagateImpact('outage', impact) === 'outage'
}

/** True when down components across this dependency belong to the same incident. */
export function impactLinksIncident(impact: DependencyImpact): boolean {
  return propagateImpact('outage', impact) !== null
}

/**
 * The `dependencies.type` column keeps the 0.3.0 values (hard, degraded, async,
 * deployment) because the mapping is 1:1, rolling updates on PostgreSQL run 0.3.0
 * and newer versions side by side, and keeping it avoids a migration.
 */
export const STORED_DEPENDENCY_TYPES = ['hard', 'degraded', 'async', 'deployment'] as const
export type StoredDependencyType = (typeof STORED_DEPENDENCY_TYPES)[number]

export const STORED_TYPE_TO_IMPACT: Readonly<Record<StoredDependencyType, DependencyImpact>> = {
  hard: 'hard',
  degraded: 'partial',
  async: 'performance',
  deployment: 'soft',
}

export const IMPACT_TO_STORED_TYPE: Readonly<Record<DependencyImpact, StoredDependencyType>> = {
  hard: 'hard',
  partial: 'degraded',
  performance: 'async',
  soft: 'deployment',
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export type LegacyDependencyType = StoredDependencyType

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export const LegacyDependencyTypeSchema = Schema.Literals(STORED_DEPENDENCY_TYPES)

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function isLegacyDependencyType(value: unknown): value is LegacyDependencyType {
  return (
    typeof value === 'string' &&
    (STORED_DEPENDENCY_TYPES as ReadonlyArray<string>).includes(value)
  )
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function impactToLegacyType(impact: DependencyImpact): LegacyDependencyType {
  return IMPACT_TO_STORED_TYPE[impact]
}

let legacyTypeWarned = false

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function warnLegacyDependencyType(context: string): void {
  if (legacyTypeWarned) return
  legacyTypeWarned = true
  console.warn(
    `[blastmesh] Deprecated dependency field "type" used in ${context}; use "impact" (${DEPENDENCY_IMPACTS.join(', ')}) instead.`,
  )
}

export function resetLegacyDependencyTypeWarning(): void {
  legacyTypeWarned = false
}

export type ResolveImpactResult =
  | { readonly ok: true; readonly impact: DependencyImpact }
  | { readonly ok: false; readonly error: string }

/** Resolves `impact` from API or JSON input, accepting deprecated `type` when omitted (`impact` wins). */
export function resolveDependencyImpactInput(
  raw: { readonly impact?: unknown; readonly type?: unknown },
  options: { readonly context: string; readonly defaultImpact?: DependencyImpact },
): ResolveImpactResult {
  const allowed = DEPENDENCY_IMPACTS.join(', ')
  if (raw.impact !== undefined) {
    return isDependencyImpact(raw.impact)
      ? { ok: true, impact: raw.impact }
      : { ok: false, error: `Invalid impact "${String(raw.impact)}". Allowed values: ${allowed}.` }
  }

  // @deprecated since 0.4.0, remove in 0.6.0: use impact
  if (raw.type !== undefined) {
    if (isLegacyDependencyType(raw.type)) {
      warnLegacyDependencyType(options.context)
      return { ok: true, impact: STORED_TYPE_TO_IMPACT[raw.type] }
    }
    return {
      ok: false,
      error: `Invalid type "${String(raw.type)}". Use "impact" with one of: ${allowed}.`,
    }
  }

  return options.defaultImpact !== undefined
    ? { ok: true, impact: options.defaultImpact }
    : { ok: false, error: `Missing required field "impact". Allowed values: ${allowed}.` }
}
