import { Schema } from 'effect'
import { ALERT_SEVERITIES } from './severity'

export const RoleSchema = Schema.Literals(['admin', 'component_owner', 'user'])
export type Role = typeof RoleSchema.Type

export const GraphLayoutModeSchema = Schema.Literals([
  'dagre-lr',
  'dagre-tb',
  'radial',
  'grid',
  'focus',
])
export type GraphLayoutMode = typeof GraphLayoutModeSchema.Type

export const GraphSchema = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  layoutMode: GraphLayoutModeSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type GraphItem = typeof GraphSchema.Type

export const CreateGraphInputSchema = Schema.Struct({
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
})
export type CreateGraphInput = typeof CreateGraphInputSchema.Type

export const UpdateGraphInputSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  layoutMode: Schema.optional(GraphLayoutModeSchema),
})
export type UpdateGraphInput = typeof UpdateGraphInputSchema.Type

/** A component to put on a graph or to take off it. */
export const GraphComponentInputSchema = Schema.Struct({
  graphId: Schema.String,
  componentId: Schema.String,
})
export type GraphComponentInput = typeof GraphComponentInputSchema.Type

export const DeleteGraphInputSchema = Schema.Struct({
  id: Schema.String,
  /** Also deletes the components that are on no other graph. */
  deleteOwnComponents: Schema.optional(Schema.Boolean),
})
export type DeleteGraphInput = typeof DeleteGraphInputSchema.Type

export const ComponentPositionEntrySchema = Schema.Struct({
  componentId: Schema.String,
  x: Schema.Number,
  y: Schema.Number,
})
export type ComponentPositionEntry = typeof ComponentPositionEntrySchema.Type

export const SaveComponentPositionsInputSchema = Schema.Struct({
  graphId: Schema.optional(Schema.String),
  layoutMode: Schema.optional(GraphLayoutModeSchema),
  clearAll: Schema.optional(Schema.Boolean),
  positions: Schema.Array(ComponentPositionEntrySchema),
})
export type SaveComponentPositionsInput =
  typeof SaveComponentPositionsInputSchema.Type

export const TagScopeSchema = Schema.Literals(['node', 'dependency'])
export type TagScope = typeof TagScopeSchema.Type

export const CustomFieldTypeSchema = Schema.Literals([
  'text',
  'number',
  'url',
  'boolean',
  'select',
])
export type CustomFieldType = typeof CustomFieldTypeSchema.Type

export const CustomFieldValueSchema = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.Boolean,
])
export type CustomFieldValue = typeof CustomFieldValueSchema.Type

export const CustomFieldsMapSchema = Schema.Record(
  Schema.String,
  CustomFieldValueSchema,
)
export type CustomFieldsMap = typeof CustomFieldsMapSchema.Type

export const CustomFieldsPatchSchema = Schema.Record(
  Schema.String,
  Schema.NullOr(CustomFieldValueSchema),
)
export type CustomFieldsPatch = typeof CustomFieldsPatchSchema.Type

export const DistanceBandSchema = Schema.Struct({
  maxDistance: Schema.Number,
  value: Schema.String,
})
export type DistanceBand = typeof DistanceBandSchema.Type

export const ComputedRuleSourceKindSchema = Schema.Literals([
  'active_outage',
  'planned_downtime',
  'node_tag',
  'custom_field',
  'scheduled_tag',
])
export type ComputedRuleSourceKind = typeof ComputedRuleSourceKindSchema.Type

export const ComputedRuleSourceSchema = Schema.Struct({
  kind: ComputedRuleSourceKindSchema,
  key: Schema.NullOr(Schema.String),
  equals: Schema.NullOr(Schema.String),
  /**
   * For `scheduled_tag`: trigger when the scheduled tag starts within this many
   * minutes before `startsAt` (0 or null = while the schedule is currently active).
   */
  leadTimeMinutes: Schema.optional(Schema.NullOr(Schema.Number)),
})
export type ComputedRuleSource = typeof ComputedRuleSourceSchema.Type

export const ComputedFieldRuleSchema = Schema.Struct({
  source: ComputedRuleSourceSchema,
  direction: Schema.Literals(['downstream', 'upstream']),
  allowedDepTagSlugs: Schema.Array(Schema.String),
  depTagWeights: Schema.Record(Schema.String, Schema.Number),
  maxDistance: Schema.Number,
  outputMode: Schema.Literals(['distance', 'bands']),
  bands: Schema.Array(DistanceBandSchema),
  fallbackValue: Schema.NullOr(Schema.String),
  flagAsAlert: Schema.Boolean,
})
export type ComputedFieldRule = typeof ComputedFieldRuleSchema.Type

export const CustomFieldDefSchema = Schema.Struct({
  id: Schema.String,
  scope: TagScopeSchema,
  key: Schema.String,
  label: Schema.String,
  fieldType: CustomFieldTypeSchema,
  options: Schema.Array(Schema.String),
  showOnGraph: Schema.Boolean,
  computedRule: Schema.NullOr(ComputedFieldRuleSchema),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type CustomFieldDef = typeof CustomFieldDefSchema.Type

export const TagLineStyleSchema = Schema.Literals([
  'solid',
  'dashed',
  'dotted',
  'double',
])
export type TagLineStyle = typeof TagLineStyleSchema.Type

export const TagAnimationTypeSchema = Schema.Literals([
  'none',
  'flow',
  'marching',
  'pulse',
  'beam',
])
export type TagAnimationType = typeof TagAnimationTypeSchema.Type

export const TagComputedRuleSchema = Schema.Struct({
  source: ComputedRuleSourceSchema,
  direction: Schema.Literals(['downstream', 'upstream']),
  allowedDepTagSlugs: Schema.Array(Schema.String),
  depTagWeights: Schema.Record(Schema.String, Schema.Number),
  minDistance: Schema.Number,
  maxDistance: Schema.Number,
  flagAsAlert: Schema.Boolean,
})
export type TagComputedRule = typeof TagComputedRuleSchema.Type

export const TagSchema = Schema.Struct({
  id: Schema.String,
  scope: TagScopeSchema,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  lineWidth: Schema.NullOr(Schema.Number),
  lineStyle: Schema.NullOr(TagLineStyleSchema),
  animationType: Schema.NullOr(TagAnimationTypeSchema),
  computedRule: Schema.NullOr(TagComputedRuleSchema),
  /** Node tags only: a component that has the tag alerts at this level. */
  alertLevel: Schema.NullOr(Schema.Literals(ALERT_SEVERITIES)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type TagItem = typeof TagSchema.Type

export const DependencyTypeSchema = Schema.Literals([
  'hard',
  'degraded',
  'async',
  'deployment',
])
export type DependencyType = typeof DependencyTypeSchema.Type

export const EventKindSchema = Schema.Literals([
  'outage',
  'planned_downtime',
  'release',
])
export type EventKind = typeof EventKindSchema.Type

export const EventStatusSchema = Schema.Literals([
  'active',
  'scheduled',
  'resolved',
])
export type EventStatus = typeof EventStatusSchema.Type

export const ImpactSeveritySchema = Schema.Literals([
  'operational',
  'release',
  'planned',
  'delayed',
  'degraded',
  'outage',
])
export type ImpactSeverity = typeof ImpactSeveritySchema.Type

export const ComponentSchema = Schema.Struct({
  id: Schema.String,
  /** Every graph that has this component. */
  graphIds: Schema.optional(Schema.Array(Schema.String)),
  slug: Schema.String,
  name: Schema.String,
  team: Schema.String,
  ownerGroup: Schema.NullOr(Schema.String),
  description: Schema.String,
  tier: Schema.Number,
  tagIds: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
  /** Position on the graph in view. */
  posX: Schema.optional(Schema.NullOr(Schema.Number)),
  posY: Schema.optional(Schema.NullOr(Schema.Number)),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type ComponentItem = typeof ComponentSchema.Type

/** Whether the graph shows this component. */
export function isOnGraph(component: Pick<ComponentItem, 'graphIds'>, graphId: string): boolean {
  return component.graphIds?.includes(graphId) ?? false
}

export const DependencySchema = Schema.Struct({
  id: Schema.String,
  sourceId: Schema.String,
  targetId: Schema.String,
  type: DependencyTypeSchema,
  impactDescription: Schema.String,
  tagIds: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
  createdAt: Schema.String,
})
export type DependencyItem = typeof DependencySchema.Type

export const DowntimeEventSchema = Schema.Struct({
  id: Schema.String,
  componentId: Schema.String,
  kind: EventKindSchema,
  status: EventStatusSchema,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.NullOr(Schema.String),
  externalSource: Schema.NullOr(Schema.String),
  externalRef: Schema.NullOr(Schema.String),
  createdBy: Schema.String,
  createdAt: Schema.String,
})
export type DowntimeEventItem = typeof DowntimeEventSchema.Type

export const TagSchedulePhaseSchema = Schema.Literals([
  'upcoming',
  'active',
  'completed',
  'cancelled',
])
export type TagSchedulePhase = typeof TagSchedulePhaseSchema.Type

export const TagScheduleSchema = Schema.Struct({
  id: Schema.String,
  componentId: Schema.String,
  tagId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.String,
  externalRef: Schema.NullOr(Schema.String),
  cancelledAt: Schema.NullOr(Schema.String),
  createdBy: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type TagScheduleItem = typeof TagScheduleSchema.Type

export const SubscriptionSchema = Schema.Struct({
  id: Schema.String,
  userSub: Schema.String,
  componentId: Schema.String,
  notifyPlanned: Schema.Boolean,
  notifyUnplanned: Schema.Boolean,
  createdAt: Schema.String,
})
export type SubscriptionItem = typeof SubscriptionSchema.Type

export const SessionUserSchema = Schema.Struct({
  sub: Schema.String,
  name: Schema.String,
  email: Schema.NullOr(Schema.String),
  role: RoleSchema,
  groups: Schema.Array(Schema.String),
  authMode: Schema.Literals(['oidc', 'dev']),
})
export type SessionUser = typeof SessionUserSchema.Type

// --- Mutation input schemas ---

export const CreateTagInputSchema = Schema.Struct({
  scope: TagScopeSchema,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  lineWidth: Schema.NullOr(Schema.Number),
  lineStyle: Schema.NullOr(TagLineStyleSchema),
  animationType: Schema.NullOr(TagAnimationTypeSchema),
  computedRule: Schema.NullOr(TagComputedRuleSchema),
  /** Left out: what the slug stands for. */
  alertLevel: Schema.optional(Schema.NullOr(Schema.Literals(ALERT_SEVERITIES))),
})
export type CreateTagInput = typeof CreateTagInputSchema.Type

export const UpdateTagInputSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  lineWidth: Schema.NullOr(Schema.Number),
  lineStyle: Schema.NullOr(TagLineStyleSchema),
  animationType: Schema.NullOr(TagAnimationTypeSchema),
  computedRule: Schema.NullOr(TagComputedRuleSchema),
  alertLevel: Schema.NullOr(Schema.Literals(ALERT_SEVERITIES)),
})
export type UpdateTagInput = typeof UpdateTagInputSchema.Type

export const DeleteTagInputSchema = Schema.Struct({
  id: Schema.String,
})
export type DeleteTagInput = typeof DeleteTagInputSchema.Type

export const SetComponentTagsInputSchema = Schema.Struct({
  componentId: Schema.String,
  tagIds: Schema.Array(Schema.String),
})
export type SetComponentTagsInput = typeof SetComponentTagsInputSchema.Type

export const SetDependencyTagsInputSchema = Schema.Struct({
  dependencyId: Schema.String,
  tagIds: Schema.Array(Schema.String),
})
export type SetDependencyTagsInput = typeof SetDependencyTagsInputSchema.Type

export const CreateCustomFieldInputSchema = Schema.Struct({
  scope: TagScopeSchema,
  key: Schema.String,
  label: Schema.String,
  fieldType: CustomFieldTypeSchema,
  options: Schema.Array(Schema.String),
  showOnGraph: Schema.Boolean,
  computedRule: Schema.NullOr(ComputedFieldRuleSchema),
})
export type CreateCustomFieldInput = typeof CreateCustomFieldInputSchema.Type

export const UpdateCustomFieldInputSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.optional(Schema.String),
  showOnGraph: Schema.optional(Schema.Boolean),
  computedRule: Schema.optional(Schema.NullOr(ComputedFieldRuleSchema)),
})
export type UpdateCustomFieldInput = typeof UpdateCustomFieldInputSchema.Type

export const DeleteCustomFieldInputSchema = Schema.Struct({
  id: Schema.String,
})
export type DeleteCustomFieldInput = typeof DeleteCustomFieldInputSchema.Type

export const SetComponentCustomFieldsInputSchema = Schema.Struct({
  componentId: Schema.String,
  customFields: CustomFieldsPatchSchema,
})
export type SetComponentCustomFieldsInput =
  typeof SetComponentCustomFieldsInputSchema.Type

export const SetDependencyCustomFieldsInputSchema = Schema.Struct({
  dependencyId: Schema.String,
  customFields: CustomFieldsPatchSchema,
})
export type SetDependencyCustomFieldsInput =
  typeof SetDependencyCustomFieldsInputSchema.Type

export const CreateComponentInputSchema = Schema.Struct({
  graphId: Schema.optional(Schema.String),
  name: Schema.String,
  slug: Schema.String,
  team: Schema.String,
  ownerGroup: Schema.NullOr(Schema.String),
  description: Schema.String,
  tier: Schema.Number,
  tagIds: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
})
export type CreateComponentInput = typeof CreateComponentInputSchema.Type

export const CreateDependencyInputSchema = Schema.Struct({
  sourceId: Schema.String,
  targetId: Schema.String,
  type: DependencyTypeSchema,
  impactDescription: Schema.String,
  tagIds: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
})
export type CreateDependencyInput = typeof CreateDependencyInputSchema.Type

export const UpdateDependencyInputSchema = Schema.Struct({
  id: Schema.String,
  type: DependencyTypeSchema,
  impactDescription: Schema.String,
})
export type UpdateDependencyInput = typeof UpdateDependencyInputSchema.Type

export const DeleteComponentInputSchema = Schema.Struct({
  id: Schema.String,
})

export const DeleteDependencyInputSchema = Schema.Struct({
  id: Schema.String,
})
export type DeleteDependencyInput = typeof DeleteDependencyInputSchema.Type

export const CreateEventInputSchema = Schema.Struct({
  componentId: Schema.String,
  kind: EventKindSchema,
  status: EventStatusSchema,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.NullOr(Schema.String),
  externalSource: Schema.NullOr(Schema.String),
  externalRef: Schema.NullOr(Schema.String),
})
export type CreateEventInput = typeof CreateEventInputSchema.Type

export const UpdateEventStatusInputSchema = Schema.Struct({
  eventId: Schema.String,
  status: EventStatusSchema,
})
export type UpdateEventStatusInput = typeof UpdateEventStatusInputSchema.Type

export const CreateTagScheduleInputSchema = Schema.Struct({
  componentId: Schema.String,
  tagId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.String,
  externalRef: Schema.NullOr(Schema.String),
})
export type CreateTagScheduleInput = typeof CreateTagScheduleInputSchema.Type

export const UpdateTagScheduleInputSchema = Schema.Struct({
  id: Schema.String,
  tagId: Schema.String,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.String,
  externalRef: Schema.NullOr(Schema.String),
  cancelledAt: Schema.optional(Schema.NullOr(Schema.String)),
})
export type UpdateTagScheduleInput = typeof UpdateTagScheduleInputSchema.Type

export const DeleteTagScheduleInputSchema = Schema.Struct({
  id: Schema.String,
})
export type DeleteTagScheduleInput = typeof DeleteTagScheduleInputSchema.Type

export const ToggleSubscriptionInputSchema = Schema.Struct({
  componentId: Schema.String,
  monitored: Schema.Boolean,
  notifyPlanned: Schema.Boolean,
  notifyUnplanned: Schema.Boolean,
})
export type ToggleSubscriptionInput = typeof ToggleSubscriptionInputSchema.Type

// --- Portable Graph JSON Export / Import schemas ---

export const GraphExportTagSchema = Schema.Struct({
  scope: TagScopeSchema,
  slug: Schema.String,
  name: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  lineWidth: Schema.NullOr(Schema.Number),
  lineStyle: Schema.NullOr(TagLineStyleSchema),
  animationType: Schema.NullOr(TagAnimationTypeSchema),
  computedRule: Schema.NullOr(TagComputedRuleSchema),
  alertLevel: Schema.NullOr(Schema.Literals(ALERT_SEVERITIES)),
})
export type GraphExportTag = typeof GraphExportTagSchema.Type

export const GraphExportCustomFieldSchema = Schema.Struct({
  scope: TagScopeSchema,
  key: Schema.String,
  label: Schema.String,
  fieldType: CustomFieldTypeSchema,
  options: Schema.Array(Schema.String),
  showOnGraph: Schema.Boolean,
  computedRule: Schema.NullOr(ComputedFieldRuleSchema),
})
export type GraphExportCustomField = typeof GraphExportCustomFieldSchema.Type

export const GraphExportComponentSchema = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  team: Schema.String,
  ownerGroup: Schema.NullOr(Schema.String),
  description: Schema.String,
  tier: Schema.Number,
  tags: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
})
export type GraphExportComponent = typeof GraphExportComponentSchema.Type

export const GraphExportDependencySchema = Schema.Struct({
  source: Schema.String,
  target: Schema.String,
  type: DependencyTypeSchema,
  impactDescription: Schema.String,
  tags: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
})
export type GraphExportDependency = typeof GraphExportDependencySchema.Type

export const GraphExportEventSchema = Schema.Struct({
  component: Schema.String,
  kind: EventKindSchema,
  status: EventStatusSchema,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.NullOr(Schema.String),
  externalSource: Schema.NullOr(Schema.String),
  externalRef: Schema.NullOr(Schema.String),
})
export type GraphExportEvent = typeof GraphExportEventSchema.Type

export const GraphExportTagScheduleSchema = Schema.Struct({
  component: Schema.String,
  tag: Schema.String,
  title: Schema.String,
  description: Schema.String,
  startsAt: Schema.String,
  endsAt: Schema.String,
  externalRef: Schema.NullOr(Schema.String),
  cancelledAt: Schema.optional(Schema.NullOr(Schema.String)),
})
export type GraphExportTagSchedule = typeof GraphExportTagScheduleSchema.Type

export const GraphExportV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  exportedAt: Schema.String,
  tags: Schema.Array(GraphExportTagSchema),
  customFields: Schema.Array(GraphExportCustomFieldSchema),
  components: Schema.Array(GraphExportComponentSchema),
  dependencies: Schema.Array(GraphExportDependencySchema),
  events: Schema.NullOr(Schema.Array(GraphExportEventSchema)),
  tagSchedules: Schema.optional(Schema.Array(GraphExportTagScheduleSchema)),
})
export type GraphExportV1 = typeof GraphExportV1Schema.Type

export const ImportGraphInputSchema = Schema.Struct({
  graphId: Schema.optional(Schema.String),
  json: Schema.String,
})
export type ImportGraphInput = typeof ImportGraphInputSchema.Type

export interface ImportGraphSummary {
  readonly tags: number
  readonly customFields: number
  readonly components: number
  readonly dependencies: number
  readonly events: number
  readonly preservedSubscriptions: number
}

// --- External Probe / Machine Status REST API schemas ---

export const ProbeAutoCreateTagSchema = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  color: Schema.NullOr(Schema.String),
  lineWidth: Schema.NullOr(Schema.Number),
  lineStyle: Schema.NullOr(TagLineStyleSchema),
})
export type ProbeAutoCreateTag = typeof ProbeAutoCreateTagSchema.Type

export const ApplyNodeProbeStatusBodySchema = Schema.Struct({
  statusTag: Schema.String,
  managedTags: Schema.Array(Schema.String),
  autoCreateTag: Schema.NullOr(ProbeAutoCreateTagSchema),
  customFields: Schema.NullOr(CustomFieldsPatchSchema),
})
export type ApplyNodeProbeStatusBody =
  typeof ApplyNodeProbeStatusBodySchema.Type

export interface ApplyNodeProbeStatusInput extends ApplyNodeProbeStatusBody {
  readonly slug: string
}

export const CheckinBodySchema = Schema.Struct({
  status: Schema.Literals(['ok', 'fail']),
  message: Schema.optional(Schema.NullOr(Schema.String)),
  durationSeconds: Schema.optional(Schema.NullOr(Schema.Number)),
  /** Slug of the node tag for a failed job; the job's own tag when left out. */
  tag: Schema.optional(Schema.NullOr(Schema.String)),
})
export type CheckinBody = typeof CheckinBodySchema.Type

export const CreateNodeBodySchema = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  team: Schema.String,
  description: Schema.String,
  tier: Schema.Number,
  tags: Schema.Array(Schema.String),
  customFields: CustomFieldsMapSchema,
})
export type CreateNodeBody = typeof CreateNodeBodySchema.Type

export const CreateEdgeBodySchema = Schema.Struct({
  source: Schema.String,
  target: Schema.String,
  type: DependencyTypeSchema,
  impactDescription: Schema.String,
  tags: Schema.Array(Schema.String),
  customFields: Schema.optional(CustomFieldsMapSchema),
})
export type CreateEdgeBody = typeof CreateEdgeBodySchema.Type

export const SetAlertsMutedInputSchema = Schema.Struct({
  componentId: Schema.String,
  muted: Schema.Boolean,
})
export type SetAlertsMutedInput = typeof SetAlertsMutedInputSchema.Type

export const SaveAlertRecipientInputSchema = Schema.Struct({
  /** Null creates a new recipient. */
  id: Schema.NullOr(Schema.String),
  name: Schema.String,
  groups: Schema.Array(Schema.String),
  enabled: Schema.Boolean,
  ntfyTopic: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  telegramChatId: Schema.NullOr(Schema.String),
})
export type SaveAlertRecipientInput = typeof SaveAlertRecipientInputSchema.Type

export const TelegramJoinCodeInputSchema = Schema.Struct({
  code: Schema.String,
})

export const AlertRecipientIdInputSchema = Schema.Struct({
  recipientId: Schema.String,
})

export const SendTestNotificationInputSchema = Schema.Struct({
  recipientId: Schema.String,
  severity: Schema.Literals(ALERT_SEVERITIES),
})

export interface ApiNodeItem {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly team: string
  /** Slugs of the graphs that show it. */
  readonly graphs: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly computedTags: ReadonlyArray<string>
  readonly customFields: CustomFieldsMap
  readonly computedFields: Record<string, string | number>
}

export interface ApiEdgeItem {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly type: DependencyType
  readonly impactDescription: string
  readonly tags: ReadonlyArray<string>
  readonly computedTags: ReadonlyArray<string>
  readonly customFields: CustomFieldsMap
}

export const PatchEntityMetaBodySchema = Schema.Struct({
  tags: Schema.NullOr(Schema.Array(Schema.String)),
  addTags: Schema.NullOr(Schema.Array(Schema.String)),
  removeTags: Schema.NullOr(Schema.Array(Schema.String)),
  customFields: Schema.NullOr(CustomFieldsPatchSchema),
})
export type PatchEntityMetaBody = typeof PatchEntityMetaBodySchema.Type

export interface PatchNodeMetaInput extends PatchEntityMetaBody {
  readonly slug: string
}

export interface PatchEdgeMetaInput extends PatchEntityMetaBody {
  readonly id: string
}

export interface ApplyNodeProbeStatusResult {
  readonly componentId: string
  readonly slug: string
  /** Null when only the managed tags were taken off. */
  readonly statusTag: string | null
  readonly tagChanged: boolean
  readonly tags: ReadonlyArray<string>
  readonly customFields: CustomFieldsMap
}

// --- Node Property & Tag History schemas ---

export const ComponentHistoryKindSchema = Schema.Literals([
  'created',
  'tags',
  'fields',
  'probe',
  'import',
])
export type ComponentHistoryKind = typeof ComponentHistoryKindSchema.Type

export const FieldChangeSchema = Schema.Struct({
  key: Schema.String,
  before: Schema.NullOr(CustomFieldValueSchema),
  after: Schema.NullOr(CustomFieldValueSchema),
})
export type FieldChange = typeof FieldChangeSchema.Type

export const ComponentHistoryEntrySchema = Schema.Struct({
  id: Schema.String,
  componentId: Schema.String,
  kind: ComponentHistoryKindSchema,
  actor: Schema.String,
  tagsAdded: Schema.Array(Schema.String),
  tagsRemoved: Schema.Array(Schema.String),
  fieldChanges: Schema.Array(FieldChangeSchema),
  createdAt: Schema.String,
})
export type ComponentHistoryEntry = typeof ComponentHistoryEntrySchema.Type

/** What happened in one entry, without who did it. */
export type HistoryChange = Pick<
  ComponentHistoryEntry,
  'kind' | 'tagsAdded' | 'tagsRemoved' | 'fieldChanges' | 'createdAt'
>

export const GetNodeHistoryInputSchema = Schema.Struct({
  componentId: Schema.String,
  /** Without a start, since the oldest entry. */
  startMs: Schema.NullOr(Schema.Finite),
  endMs: Schema.NullOr(Schema.Finite),
})
export type GetNodeHistoryInput = typeof GetNodeHistoryInputSchema.Type

/** Time, average, lowest and highest value; null where nothing was measured. */
export type SeriesPoint = readonly [
  at: number,
  value: number | null,
  min: number | null,
  max: number | null,
]

/** One check of a component. */
export interface CheckItem {
  readonly at: number
  readonly key: string
  readonly value: number | null
  readonly statusTags: ReadonlyArray<string>
}

export interface NodeHistory {
  readonly startMs: number
  readonly endMs: number
  readonly nowMs: number
  /** Newest first, from the start up to now. */
  readonly entries: ReadonlyArray<ComponentHistoryEntry>
  /** Nothing is known about the time before. */
  readonly recordedFromMs: number | null
  readonly series: Readonly<Record<string, ReadonlyArray<SeriesPoint>>>
  /** The newest checks of the period. */
  readonly checks: ReadonlyArray<CheckItem>
}

export const GetMeshHistoryInputSchema = Schema.Struct({
  graph: Schema.String,
  /** Without a start, since the oldest entry. */
  startMs: Schema.NullOr(Schema.Finite),
  endMs: Schema.NullOr(Schema.Finite),
  /** Changes of these tags and properties; measured ones, such as a latency, come as series. */
  tags: Schema.Array(Schema.String),
  fields: Schema.Array(Schema.String),
})
export type GetMeshHistoryInput = typeof GetMeshHistoryInputSchema.Type

// --- URL search schemas (URL is the state) ---

export const MeshModeSchema = Schema.Literals([
  'all',
  'monitored',
  'only_mine',
  'impacted',
])
export type MeshMode = typeof MeshModeSchema.Type

export const MeshDisplaySchema = Schema.Literals(['dim', 'hide'])
export type MeshDisplay = typeof MeshDisplaySchema.Type

export const MeshEventFilterSchema = Schema.Literals([
  'all',
  'active',
  'planned',
])
export type MeshEventFilter = typeof MeshEventFilterSchema.Type

export const MESH_SEARCH_DEFAULTS = {
  graph: 'default',
  q: '',
  team: 'all',
  mode: 'all' as MeshMode,
  display: 'hide' as MeshDisplay,
  events: 'all' as MeshEventFilter,
  depTag: 'all',
  nodeTag: 'all',
  health: 'all',
  host: 'all',
  /** Component shown with its neighbours instead of the map. */
  focus: '',
  selected: '',
  edge: '',
} as const

export const MeshSearchSchema = Schema.Struct({
  graph: Schema.String,
  q: Schema.String,
  team: Schema.String,
  mode: MeshModeSchema,
  display: MeshDisplaySchema,
  events: MeshEventFilterSchema,
  depTag: Schema.String,
  nodeTag: Schema.String,
  health: Schema.String,
  host: Schema.String,
  focus: Schema.String,
  selected: Schema.String,
  edge: Schema.String,
})
export type MeshSearch = typeof MeshSearchSchema.Type

export const parseMeshSearch = (raw: Record<string, unknown>): MeshSearch => {
  const candidate = {
    graph:
      typeof raw.graph === 'string' && raw.graph.trim()
        ? raw.graph.trim().toLowerCase()
        : MESH_SEARCH_DEFAULTS.graph,
    q: typeof raw.q === 'string' ? raw.q : MESH_SEARCH_DEFAULTS.q,
    team: typeof raw.team === 'string' ? raw.team : MESH_SEARCH_DEFAULTS.team,
    mode:
      raw.mode === 'all' ||
      raw.mode === 'monitored' ||
      raw.mode === 'only_mine' ||
      raw.mode === 'impacted'
        ? raw.mode
        : MESH_SEARCH_DEFAULTS.mode,
    display:
      raw.display === 'dim' || raw.display === 'hide'
        ? raw.display
        : MESH_SEARCH_DEFAULTS.display,
    events:
      raw.events === 'all' ||
      raw.events === 'active' ||
      raw.events === 'planned'
        ? raw.events
        : MESH_SEARCH_DEFAULTS.events,
    depTag:
      typeof raw.depTag === 'string' && raw.depTag.trim()
        ? raw.depTag
        : MESH_SEARCH_DEFAULTS.depTag,
    nodeTag:
      typeof raw.nodeTag === 'string' && raw.nodeTag.trim()
        ? raw.nodeTag
        : MESH_SEARCH_DEFAULTS.nodeTag,
    health:
      typeof raw.health === 'string' && raw.health.trim()
        ? raw.health
        : MESH_SEARCH_DEFAULTS.health,
    host:
      typeof raw.host === 'string' && raw.host.trim()
        ? raw.host
        : MESH_SEARCH_DEFAULTS.host,
    focus: typeof raw.focus === 'string' ? raw.focus : MESH_SEARCH_DEFAULTS.focus,
    selected:
      typeof raw.selected === 'string'
        ? raw.selected
        : MESH_SEARCH_DEFAULTS.selected,
    edge:
      typeof raw.edge === 'string' ? raw.edge : MESH_SEARCH_DEFAULTS.edge,
  }
  return Schema.decodeUnknownSync(MeshSearchSchema)(candidate)
}

export const meshSearchValidator = {
  types: {
    input: {} as Partial<MeshSearch>,
    output: {} as MeshSearch,
  },
  parse: (raw: unknown): MeshSearch =>
    parseMeshSearch(
      typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {},
    ),
}

export const stripDefaultMeshSearch = (
  search: Partial<MeshSearch>,
): Partial<MeshSearch> =>
  Object.fromEntries(
    Object.entries(search).filter(
      ([key, value]) =>
        value && value !== MESH_SEARCH_DEFAULTS[key as keyof typeof MESH_SEARCH_DEFAULTS],
    ),
  )

export const GRAPH_SEARCH_DEFAULTS = {
  graph: 'default',
} as const

export const GraphSearchSchema = Schema.Struct({
  graph: Schema.String,
})
export type GraphSearch = typeof GraphSearchSchema.Type

export const graphSearchValidator = {
  types: {
    input: {} as Partial<GraphSearch>,
    output: {} as GraphSearch,
  },
  parse: (raw: unknown): GraphSearch => {
    const rec =
      typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {}
    return {
      graph:
        typeof rec.graph === 'string' && rec.graph.trim()
          ? rec.graph.trim().toLowerCase()
          : GRAPH_SEARCH_DEFAULTS.graph,
    }
  },
}

const HistoryRangeSchema = Schema.Literals([
  '15m',
  '1h',
  '6h',
  '24h',
  'today',
  'yesterday',
  '7d',
  '30d',
  'last_month',
  'all',
  'custom',
])

export const HistorySearchSchema = Schema.Struct({
  graph: Schema.String,
  /** Component slugs. */
  node: Schema.String,
  nodeTag: Schema.String,
  host: Schema.String,
  team: Schema.String,
  /** Tags and properties to show; "none" when nothing is chosen. */
  tag: Schema.String,
  field: Schema.String,
  range: HistoryRangeSchema,
  /** Local times of a custom range. */
  from: Schema.String,
  to: Schema.String,
  groupBy: Schema.Literals(['subject', 'component']),
  absent: Schema.Literals(['hide', 'show']),
  changed: Schema.Boolean,
})
export type HistorySearch = typeof HistorySearchSchema.Type

export const HISTORY_SEARCH_DEFAULTS: HistorySearch = {
  graph: 'default',
  node: 'all',
  nodeTag: 'all',
  host: 'all',
  team: 'all',
  tag: 'probe.status.up,probe.status.degraded,probe.status.down',
  field: 'none',
  range: '24h',
  from: '',
  to: '',
  groupBy: 'subject',
  absent: 'hide',
  changed: false,
}

export const historySearchValidator = {
  types: {
    input: {} as Partial<HistorySearch>,
    output: {} as HistorySearch,
  },
  parse: (raw: unknown): HistorySearch => {
    const given = typeof raw === 'object' && raw !== null ? raw : {}
    // A value that is not allowed falls back to its default, the others stay.
    const valid = Object.entries(given).filter(
      ([key, value]) =>
        value !== '' &&
        key in HISTORY_SEARCH_DEFAULTS &&
        Schema.is(HistorySearchSchema)({ ...HISTORY_SEARCH_DEFAULTS, [key]: value }),
    )
    return { ...HISTORY_SEARCH_DEFAULTS, ...Object.fromEntries(valid) }
  },
}

export const ComponentsStatusFilterSchema = Schema.Literals([
  'all',
  'impacted',
  'watched',
])
export type ComponentsStatusFilter = typeof ComponentsStatusFilterSchema.Type

export const COMPONENTS_SEARCH_DEFAULTS = {
  graph: 'default',
  q: '',
  team: 'all',
  nodeTag: 'all',
  status: 'all' as ComponentsStatusFilter,
} as const

export const ComponentsSearchSchema = Schema.Struct({
  graph: Schema.String,
  q: Schema.String,
  team: Schema.String,
  nodeTag: Schema.String,
  status: ComponentsStatusFilterSchema,
})
export type ComponentsSearch = typeof ComponentsSearchSchema.Type

export const parseComponentsSearch = (
  raw: Record<string, unknown>,
): ComponentsSearch => {
  const candidate = {
    graph:
      typeof raw.graph === 'string' && raw.graph.trim()
        ? raw.graph.trim().toLowerCase()
        : COMPONENTS_SEARCH_DEFAULTS.graph,
    q: typeof raw.q === 'string' ? raw.q : COMPONENTS_SEARCH_DEFAULTS.q,
    team:
      typeof raw.team === 'string' && raw.team.trim()
        ? raw.team
        : COMPONENTS_SEARCH_DEFAULTS.team,
    nodeTag:
      typeof raw.nodeTag === 'string' && raw.nodeTag.trim()
        ? raw.nodeTag
        : COMPONENTS_SEARCH_DEFAULTS.nodeTag,
    status:
      raw.status === 'all' ||
      raw.status === 'impacted' ||
      raw.status === 'watched'
        ? raw.status
        : COMPONENTS_SEARCH_DEFAULTS.status,
  }
  return Schema.decodeUnknownSync(ComponentsSearchSchema)(candidate)
}

export const componentsSearchValidator = {
  types: {
    input: {} as Partial<ComponentsSearch>,
    output: {} as ComponentsSearch,
  },
  parse: (raw: unknown): ComponentsSearch =>
    parseComponentsSearch(
      typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {},
    ),
}

export const CalendarKindFilterSchema = Schema.Literals([
  'all',
  'scheduled_tag',
  'outage',
  'planned_downtime',
  'release',
])
export type CalendarKindFilter = typeof CalendarKindFilterSchema.Type

export const CALENDAR_SEARCH_DEFAULTS = {
  graph: 'default',
  kind: 'all' as CalendarKindFilter,
  monitoredOnly: false,
} as const

export const CalendarSearchSchema = Schema.Struct({
  graph: Schema.String,
  kind: CalendarKindFilterSchema,
  monitoredOnly: Schema.Boolean,
})
export type CalendarSearch = typeof CalendarSearchSchema.Type

export const parseCalendarSearch = (
  raw: Record<string, unknown>,
): CalendarSearch => {
  const candidate = {
    graph:
      typeof raw.graph === 'string' && raw.graph.trim()
        ? raw.graph.trim().toLowerCase()
        : CALENDAR_SEARCH_DEFAULTS.graph,
    kind:
      raw.kind === 'all' ||
      raw.kind === 'scheduled_tag' ||
      raw.kind === 'outage' ||
      raw.kind === 'planned_downtime' ||
      raw.kind === 'release'
        ? raw.kind
        : CALENDAR_SEARCH_DEFAULTS.kind,
    monitoredOnly:
      raw.monitoredOnly === true || raw.monitoredOnly === 'true'
        ? true
        : CALENDAR_SEARCH_DEFAULTS.monitoredOnly,
  }
  return Schema.decodeUnknownSync(CalendarSearchSchema)(candidate)
}

export const calendarSearchValidator = {
  types: {
    input: {} as Partial<CalendarSearch>,
    output: {} as CalendarSearch,
  },
  parse: (raw: unknown): CalendarSearch =>
    parseCalendarSearch(
      typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : {},
    ),
}

export const stripDefaultCalendarSearch = (
  search: Partial<CalendarSearch>,
): { graph?: string; kind?: CalendarKindFilter; monitoredOnly?: boolean } => {
  const out: {
    graph?: string
    kind?: CalendarKindFilter
    monitoredOnly?: boolean
  } = {}
  if (search.graph && search.graph !== CALENDAR_SEARCH_DEFAULTS.graph) {
    out.graph = search.graph
  }
  if (search.kind && search.kind !== CALENDAR_SEARCH_DEFAULTS.kind) {
    out.kind = search.kind
  }
  if (search.monitoredOnly) {
    out.monitoredOnly = true
  }
  return out
}

export function parseMultiFilter(raw: string): ReadonlyArray<string> {
  if (!raw || raw === 'all') return []
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && s !== 'all'),
    ),
  )
}

export function formatMultiFilter(values: ReadonlyArray<string>): string {
  const clean = Array.from(
    new Set(
      values.map((s) => s.trim()).filter((s) => s.length > 0 && s !== 'all'),
    ),
  )
  return clean.length === 0 ? 'all' : clean.join(',')
}

export const DEPENDENCY_TYPE_META: Record<
  DependencyType,
  { label: string; shortImpact: string }
> = {
  hard: {
    label: 'Hard',
    shortImpact: 'Outage takes dependent down',
  },
  degraded: {
    label: 'Degraded',
    shortImpact: 'Outage degrades dependent features',
  },
  async: {
    label: 'Async',
    shortImpact: 'Outage causes queuing or delay',
  },
  deployment: {
    label: 'Deployment',
    shortImpact: 'Runtime unaffected; release coordination only',
  },
}

export const TAG_LINE_STYLE_META: Record<
  TagLineStyle,
  { label: string; dasharray?: string }
> = {
  solid: { label: 'Solid' },
  dashed: { label: 'Dashed', dasharray: '9 5' },
  dotted: { label: 'Dotted', dasharray: '2.5 5' },
  double: { label: 'Double' },
}

export const TAG_ANIMATION_META: Record<
  TagAnimationType,
  { label: string; description: string }
> = {
  none: { label: 'Static', description: 'No line animation' },
  flow: { label: 'Flow', description: 'Steady flowing dashes along direction' },
  marching: { label: 'Fast Flow', description: 'Rapid directional signal dashes' },
  pulse: { label: 'Pulse', description: 'Rhythmic opacity glow along the line' },
  beam: { label: 'Beam', description: 'Traveling signal dot along the arrow' },
}

export const SEVERITY_META: Record<
  ImpactSeverity,
  { label: string; rank: number }
> = {
  operational: { label: 'Operational', rank: 0 },
  release: { label: 'Release', rank: 1 },
  planned: { label: 'Planned Downtime', rank: 2 },
  delayed: { label: 'Delayed', rank: 3 },
  degraded: { label: 'Degraded', rank: 4 },
  outage: { label: 'Outage', rank: 5 },
}
