import { ALERT_SEVERITIES } from '../domain/severity'

export { ALERT_SEVERITIES }

export const DEFAULT_GRAPH_ID = 'graph-default'
export const DEFAULT_GRAPH_SLUG = 'default'

export const GRAPH_LAYOUT_MODES = [
  'dagre-lr',
  'dagre-tb',
  'radial',
  'grid',
  'focus',
] as const
export type GraphLayoutModeEnum = (typeof GRAPH_LAYOUT_MODES)[number]

export const TAG_SCOPES = ['node', 'dependency'] as const
export type TagScopeEnum = (typeof TAG_SCOPES)[number]

export const TAG_LINE_STYLES = ['solid', 'dashed', 'dotted', 'double'] as const
export type TagLineStyleEnum = (typeof TAG_LINE_STYLES)[number]

export const TAG_ANIMATION_TYPES = [
  'none',
  'flow',
  'marching',
  'pulse',
  'beam',
] as const
export type TagAnimationTypeEnum = (typeof TAG_ANIMATION_TYPES)[number]

export const CUSTOM_FIELD_TYPES = [
  'text',
  'number',
  'url',
  'boolean',
  'select',
] as const
export type CustomFieldTypeEnum = (typeof CUSTOM_FIELD_TYPES)[number]

export const DEPENDENCY_TYPES = [
  'hard',
  'degraded',
  'async',
  'deployment',
] as const
export type DependencyTypeEnum = (typeof DEPENDENCY_TYPES)[number]

export const DOWNTIME_EVENT_KINDS = [
  'outage',
  'planned_downtime',
  'release',
] as const
export type DowntimeEventKindEnum = (typeof DOWNTIME_EVENT_KINDS)[number]

export const DOWNTIME_EVENT_STATUSES = [
  'active',
  'scheduled',
  'resolved',
] as const
export type DowntimeEventStatusEnum = (typeof DOWNTIME_EVENT_STATUSES)[number]

export const COMPONENT_HISTORY_KINDS = [
  'created',
  'tags',
  'fields',
  'probe',
  'import',
] as const
export type ComponentHistoryKindEnum = (typeof COMPONENT_HISTORY_KINDS)[number]

export const ALERT_PHASES = ['pending', 'firing', 'suppressed'] as const
export type AlertPhaseEnum = (typeof ALERT_PHASES)[number]

export const ALERT_NOTIFICATION_KINDS = ['alert', 'test'] as const
export type AlertNotificationKindEnum = (typeof ALERT_NOTIFICATION_KINDS)[number]

export const ALERT_DELIVERY_CHANNELS = ['ntfy', 'email', 'telegram'] as const
export type AlertDeliveryChannelEnum = (typeof ALERT_DELIVERY_CHANNELS)[number]

export const ALERT_DELIVERY_STATUSES = ['pending', 'sent', 'failed'] as const
export type AlertDeliveryStatusEnum = (typeof ALERT_DELIVERY_STATUSES)[number]
