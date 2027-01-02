import { Schema } from 'effect'
import type { ImpactSeverity } from './schema'

export const DEPENDENCY_IMPACTS = [
  'hard',
  'partial',
  'performance',
  'soft',
] as const
export type DependencyImpact = (typeof DEPENDENCY_IMPACTS)[number]

export const DependencyImpactSchema = Schema.Literals(DEPENDENCY_IMPACTS)

export const DEFAULT_DEPENDENCY_IMPACT: DependencyImpact = 'partial'

export const DEPENDENCY_IMPACT_META: Readonly<
  Record<DependencyImpact, { readonly label: string; readonly description: string }>
> = {
  hard: {
    label: 'Hard',
    description: 'Target is down',
  },
  partial: {
    label: 'Partial',
    description: 'Target loses a part of its features',
  },
  performance: {
    label: 'Performance',
    description: 'Target works, but slower',
  },
  soft: {
    label: 'Soft',
    description: 'Target works normally, though fewer users may reach it',
  },
}

export function isDependencyImpact(value: unknown): value is DependencyImpact {
  return (
    typeof value === 'string' &&
    (DEPENDENCY_IMPACTS as ReadonlyArray<string>).includes(value)
  )
}

/**
 * Single propagation rule shared by the map and alerts.
 * Describes what state reaches the target across a dependency of `impact`.
 */
export function propagateImpact(
  incoming: ImpactSeverity,
  impact: DependencyImpact,
): ImpactSeverity | null {
  if (incoming === 'operational') return null
  if (impact === 'soft') return null
  if (incoming === 'planned' || incoming === 'release') return incoming

  switch (impact) {
    case 'hard':
      return incoming
    case 'partial':
      return incoming === 'outage' ? 'degraded' : incoming
    case 'performance':
      return 'delayed'
  }
}

/** True when an upstream outage takes the target down too (suppresses alerts, carries maintenance). */
export function impactSuppressesOutage(impact: DependencyImpact): boolean {
  return propagateImpact('outage', impact) === 'outage'
}

/** True when down components across this dependency belong to the same incident. */
export function impactLinksIncident(impact: DependencyImpact): boolean {
  return propagateImpact('outage', impact) !== null
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export const LEGACY_DEPENDENCY_TYPES = [
  'hard',
  'degraded',
  'async',
  'deployment',
] as const

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export type LegacyDependencyType = (typeof LEGACY_DEPENDENCY_TYPES)[number]

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export const LegacyDependencyTypeSchema = Schema.Literals(LEGACY_DEPENDENCY_TYPES)

// @deprecated since 0.4.0, remove in 0.6.0: use impact
const LEGACY_TO_IMPACT: Readonly<Record<LegacyDependencyType, DependencyImpact>> = {
  hard: 'hard',
  degraded: 'partial',
  async: 'performance',
  deployment: 'soft',
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
const IMPACT_TO_LEGACY: Readonly<Record<DependencyImpact, LegacyDependencyType>> = {
  hard: 'hard',
  partial: 'degraded',
  performance: 'async',
  soft: 'deployment',
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function isLegacyDependencyType(
  value: unknown,
): value is LegacyDependencyType {
  return (
    typeof value === 'string' &&
    (LEGACY_DEPENDENCY_TYPES as ReadonlyArray<string>).includes(value)
  )
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function legacyTypeToImpact(legacy: LegacyDependencyType): DependencyImpact {
  return LEGACY_TO_IMPACT[legacy]
}

// @deprecated since 0.4.0, remove in 0.6.0: use impact
export function impactToLegacyType(impact: DependencyImpact): LegacyDependencyType {
  return IMPACT_TO_LEGACY[impact]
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

/**
 * Resolves `impact` from external API or JSON input, accepting the deprecated `type`
 * field when `impact` is omitted. When both are present, `impact` wins.
 */
export function resolveDependencyImpactInput(
  raw: { readonly impact?: unknown; readonly type?: unknown },
  options: {
    readonly context: string
    readonly defaultImpact?: DependencyImpact
  },
): ResolveImpactResult {
  const allowed = DEPENDENCY_IMPACTS.join(', ')
  if (raw.impact !== undefined) {
    if (isDependencyImpact(raw.impact)) {
      return { ok: true, impact: raw.impact }
    }
    return {
      ok: false,
      error: `Invalid impact "${String(raw.impact)}". Allowed values: ${allowed}.`,
    }
  }

  // @deprecated since 0.4.0, remove in 0.6.0: use impact
  if (raw.type !== undefined) {
    if (isLegacyDependencyType(raw.type)) {
      warnLegacyDependencyType(options.context)
      return { ok: true, impact: legacyTypeToImpact(raw.type) }
    }
    return {
      ok: false,
      error: `Invalid type "${String(raw.type)}". Use "impact" with one of: ${allowed}.`,
    }
  }

  if (options.defaultImpact !== undefined) {
    return { ok: true, impact: options.defaultImpact }
  }

  return {
    ok: false,
    error: `Missing required field "impact". Allowed values: ${allowed}.`,
  }
}
