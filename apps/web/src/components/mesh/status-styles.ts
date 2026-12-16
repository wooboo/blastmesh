import type { DependencyType, EventKind, ImpactSeverity } from '@/domain/schema'

export interface SeverityStyle {
  readonly label: string
  readonly colorVar: string
  readonly bgVar: string
}

export const SEVERITY_STYLES: Record<ImpactSeverity, SeverityStyle> = {
  operational: {
    label: 'Operational',
    colorVar: 'var(--status-operational)',
    bgVar: 'var(--status-operational-bg)',
  },
  release: {
    label: 'Release',
    colorVar: 'var(--status-release)',
    bgVar: 'var(--status-release-bg)',
  },
  planned: {
    label: 'Planned Downtime',
    colorVar: 'var(--status-planned)',
    bgVar: 'var(--status-planned-bg)',
  },
  delayed: {
    label: 'Delayed',
    colorVar: 'var(--status-delayed)',
    bgVar: 'var(--status-delayed-bg)',
  },
  degraded: {
    label: 'Degraded',
    colorVar: 'var(--status-degraded)',
    bgVar: 'var(--status-degraded-bg)',
  },
  outage: {
    label: 'Outage',
    colorVar: 'var(--status-outage)',
    bgVar: 'var(--status-outage-bg)',
  },
}

export const EVENT_KIND_LABELS: Record<EventKind, string> = {
  outage: 'Unplanned Outage',
  planned_downtime: 'Planned Downtime',
  release: 'Release',
}

export const DEPENDENCY_BADGE_LABELS: Record<DependencyType, string> = {
  hard: 'Hard',
  degraded: 'Degraded',
  async: 'Async',
  deployment: 'Deploy',
}
