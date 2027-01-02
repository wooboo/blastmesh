import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

import type { IncidentTold } from '../domain/alerts'
import type { AlertSeverity } from '../domain/severity'
import {
  DEFAULT_GRAPH_ID,
  type AlertDeliveryChannelEnum,
  type AlertDeliveryStatusEnum,
  type AlertNotificationKindEnum,
  type AlertPhaseEnum,
  type ComponentHistoryKindEnum,
  type CustomFieldTypeEnum,
  type DependencyTypeEnum,
  type DowntimeEventKindEnum,
  type DowntimeEventStatusEnum,
  type GraphLayoutModeEnum,
  type TagAnimationTypeEnum,
  type TagLineStyleEnum,
  type TagScopeEnum,
} from './schema'

/** Byte-order text so sorting and range comparisons match SQLite across any server locale. */
const cText = <T extends string = string>(name: string) =>
  customType<{ data: T; driverData: T }>({
    dataType: () => 'text COLLATE "C"',
  })(name)

export const graphs = pgTable('graphs', {
  id: cText('id').primaryKey(),
  slug: cText('slug').notNull().unique(),
  name: cText('name').notNull(),
  description: cText('description').notNull().default(''),
  layoutMode: cText<GraphLayoutModeEnum>('layout_mode')
    .notNull()
    .default('dagre-lr'),
  createdAt: cText('created_at').notNull(),
  updatedAt: cText('updated_at').notNull(),
})

export const tags = pgTable(
  'tags',
  {
    id: cText('id').primaryKey(),
    graphId: cText('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    scope: cText<TagScopeEnum>('scope').notNull(),
    slug: cText('slug').notNull(),
    name: cText('name').notNull(),
    description: cText('description').notNull(),
    color: cText('color'),
    lineWidth: integer('line_width'),
    lineStyle: cText<TagLineStyleEnum>('line_style'),
    animationType: cText<TagAnimationTypeEnum>('animation_type'),
    computedRuleJson: cText('computed_rule_json'),
    alertLevel: cText<AlertSeverity>('alert_level'),
    createdAt: cText('created_at').notNull(),
    updatedAt: cText('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('tags_graph_scope_slug_idx').on(
      table.graphId,
      table.scope,
      table.slug,
    ),
  ],
)

export const customFields = pgTable(
  'custom_fields',
  {
    id: cText('id').primaryKey(),
    graphId: cText('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    scope: cText<TagScopeEnum>('scope').notNull(),
    key: cText('key').notNull(),
    label: cText('label').notNull(),
    fieldType: cText<CustomFieldTypeEnum>('field_type')
      .notNull()
      .default('text'),
    optionsJson: cText('options_json').notNull().default('[]'),
    showOnGraph: boolean('show_on_graph').notNull().default(false),
    computedRuleJson: cText('computed_rule_json'),
    createdAt: cText('created_at').notNull(),
    updatedAt: cText('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('custom_fields_graph_scope_key_idx').on(
      table.graphId,
      table.scope,
      table.key,
    ),
  ],
)

export const components = pgTable(
  'components',
  {
    id: cText('id').primaryKey(),
    graphId: cText('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    slug: cText('slug').notNull(),
    name: cText('name').notNull(),
    team: cText('team').notNull(),
    ownerGroup: cText('owner_group'),
    description: cText('description').notNull(),
    // The API accepts fractions, and an `integer` column of SQLite keeps them.
    tier: doublePrecision('tier').notNull().default(1),
    customFieldsJson: cText('custom_fields_json').notNull().default('{}'),
    posX: doublePrecision('pos_x'),
    posY: doublePrecision('pos_y'),
    /** Nothing is known about the time before. */
    historyFrom: cText('history_from'),
    createdAt: cText('created_at').notNull(),
    updatedAt: cText('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('components_graph_slug_idx').on(table.graphId, table.slug),
  ],
)

export const componentTags = pgTable(
  'component_tags',
  {
    id: cText('id').primaryKey(),
    componentId: cText('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    tagId: cText('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('component_tags_comp_tag_idx').on(
      table.componentId,
      table.tagId,
    ),
  ],
)

// The first migration also adds `rowid`, which SQLite has in every table, for the order of adding.
export const dependencies = pgTable(
  'dependencies',
  {
    id: cText('id').primaryKey(),
    graphId: cText('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    sourceId: cText('source_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    targetId: cText('target_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    type: cText<DependencyTypeEnum>('type').notNull(),
    impactDescription: cText('impact_description').notNull(),
    customFieldsJson: cText('custom_fields_json').notNull().default('{}'),
    createdAt: cText('created_at').notNull(),
  },
  (table) => [index('dependencies_graph_idx').on(table.graphId)],
)

export const dependencyTags = pgTable(
  'dependency_tags',
  {
    id: cText('id').primaryKey(),
    dependencyId: cText('dependency_id')
      .notNull()
      .references(() => dependencies.id, { onDelete: 'cascade' }),
    tagId: cText('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    uniqueIndex('dependency_tags_dep_tag_idx').on(
      table.dependencyId,
      table.tagId,
    ),
  ],
)

export const downtimeEvents = pgTable('downtime_events', {
  id: cText('id').primaryKey(),
  componentId: cText('component_id')
    .notNull()
    .references(() => components.id, { onDelete: 'cascade' }),
  kind: cText<DowntimeEventKindEnum>('kind').notNull(),
  status: cText<DowntimeEventStatusEnum>('status').notNull(),
  title: cText('title').notNull(),
  description: cText('description').notNull(),
  startsAt: cText('starts_at').notNull(),
  endsAt: cText('ends_at'),
  externalSource: cText('external_source'),
  externalRef: cText('external_ref'),
  createdBy: cText('created_by').notNull(),
  createdAt: cText('created_at').notNull(),
})

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: cText('id').primaryKey(),
    userSub: cText('user_sub').notNull(),
    componentId: cText('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    notifyPlanned: boolean('notify_planned').notNull().default(true),
    notifyUnplanned: boolean('notify_unplanned').notNull().default(true),
    createdAt: cText('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('subscriptions_user_component_idx').on(
      table.userSub,
      table.componentId,
    ),
  ],
)

export const componentHistory = pgTable(
  'component_history',
  {
    id: cText('id').primaryKey(),
    componentId: cText('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    kind: cText<ComponentHistoryKindEnum>('kind').notNull(),
    actor: cText('actor').notNull(),
    tagsAddedJson: cText('tags_added_json').notNull().default('[]'),
    tagsRemovedJson: cText('tags_removed_json').notNull().default('[]'),
    fieldChangesJson: cText('field_changes_json').notNull().default('[]'),
    createdAt: cText('created_at').notNull(),
  },
  (table) => [
    index('component_history_comp_created_idx').on(
      table.componentId,
      table.createdAt,
    ),
  ],
)

/** One measured value of a component. Samples refer to it by number to stay small. */
export const historySeries = pgTable(
  'history_series',
  {
    // Never reused, so samples of a deleted component stay unreachable until they expire.
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    // No foreign key: graph import deletes and re-inserts components with the same id.
    componentId: cText('component_id').notNull(),
    /** Empty for checks that measure nothing. */
    key: cText('key').notNull(),
  },
  (table) => [
    uniqueIndex('history_series_comp_key_idx').on(table.componentId, table.key),
  ],
)

export const historyStatuses = pgTable('history_statuses', {
  id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
  slug: cText('slug').notNull().unique(),
})

/** Every single check. */
export const checks = pgTable(
  'checks',
  {
    /** Unix seconds. */
    t: bigint('t', { mode: 'number' }).notNull(),
    series: integer('series').notNull(),
    value: doublePrecision('value'),
    status: integer('status'),
  },
  (table) => [primaryKey({ columns: [table.t, table.series] })],
)

/** Averages of the checks over periods of `step` seconds that start at `t`. */
export const checkAverages = pgTable(
  'check_averages',
  {
    step: integer('step').notNull(),
    t: bigint('t', { mode: 'number' }).notNull(),
    series: integer('series').notNull(),
    n: integer('n').notNull(),
    sum: doublePrecision('sum').notNull(),
    min: doublePrecision('min').notNull(),
    max: doublePrecision('max').notNull(),
  },
  (table) => [primaryKey({ columns: [table.step, table.t, table.series] })],
)

/** Settings changed in the app. */
export const appSettings = pgTable('app_settings', {
  key: cText('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: cText('updated_at').notNull(),
})

export const tagSchedules = pgTable(
  'tag_schedules',
  {
    id: cText('id').primaryKey(),
    componentId: cText('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    tagId: cText('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    title: cText('title').notNull(),
    description: cText('description').notNull().default(''),
    startsAt: cText('starts_at').notNull(),
    endsAt: cText('ends_at').notNull(),
    externalRef: cText('external_ref'),
    cancelledAt: cText('cancelled_at'),
    createdBy: cText('created_by').notNull(),
    createdAt: cText('created_at').notNull(),
    updatedAt: cText('updated_at').notNull(),
  },
  (table) => [
    index('tag_schedules_comp_starts_idx').on(
      table.componentId,
      table.startsAt,
    ),
    index('tag_schedules_window_idx').on(table.startsAt, table.endsAt),
  ],
)

/** Current alert state per key (component id or `system:*`); healthy keys have no row. */
export const alertStates = pgTable('alert_states', {
  // No foreign key: graph import deletes and re-inserts components with the same id.
  key: cText('key').primaryKey(),
  name: cText('name').notNull(),
  phase: cText<AlertPhaseEnum>('phase').notNull(),
  severity: cText<AlertSeverity>('severity').notNull().default('warning'),
  reason: cText('reason').notNull(),
  since: cText('since').notNull(),
  graceSince: cText('grace_since').notNull(),
  firedAt: cText('fired_at'),
  recoveringSince: cText('recovering_since'),
  suppressedBy: cText('suppressed_by'),
  incidentId: cText('incident_id'),
  root: boolean('root').notNull(),
})

/** Open incidents; members point here through `alert_states.incident_id`. */
export const alertIncidents = pgTable('alert_incidents', {
  id: cText('id').primaryKey(),
  startedAt: cText('started_at').notNull(),
  told: jsonb('told').$type<ReadonlyArray<IncidentTold>>().notNull(),
})

/** Recipients added by an admin. The default one comes from the environment. */
export const alertRecipients = pgTable('alert_recipients', {
  id: cText('id').primaryKey(),
  name: cText('name').notNull(),
  groups: jsonb('groups').$type<ReadonlyArray<string>>().notNull(),
  enabled: boolean('enabled').notNull(),
  ntfyTopic: cText('ntfy_topic'),
  email: cText('email'),
  telegramChatId: cText('telegram_chat_id'),
  createdAt: cText('created_at').notNull(),
  updatedAt: cText('updated_at').notNull(),
})

/** One message for one recipient. */
export const alertNotifications = pgTable(
  'alert_notifications',
  {
    id: cText('id').primaryKey(),
    kind: cText<AlertNotificationKindEnum>('kind').notNull(),
    // No foreign key: the history outlives a deleted recipient.
    recipientId: cText('recipient_id').notNull(),
    recipientName: cText('recipient_name').notNull(),
    title: cText('title').notNull(),
    body: cText('body').notNull(),
    severity: cText<AlertSeverity>('priority').notNull(),
    createdAt: cText('created_at').notNull(),
  },
  (table) => [index('alert_notifications_created_idx').on(table.createdAt)],
)

/** Outbox: one row per message and channel, so channels fail independently. */
export const alertDeliveries = pgTable(
  'alert_deliveries',
  {
    id: cText('id').primaryKey(),
    notificationId: cText('notification_id')
      .notNull()
      .references(() => alertNotifications.id, { onDelete: 'cascade' }),
    channel: cText<AlertDeliveryChannelEnum>('channel').notNull(),
    status: cText<AlertDeliveryStatusEnum>('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: cText('next_attempt_at').notNull(),
    claimedUntil: cText('claimed_until'),
    lastError: cText('last_error'),
    deliveredAt: cText('delivered_at'),
  },
  (table) => [
    uniqueIndex('alert_deliveries_notif_channel_idx').on(
      table.notificationId,
      table.channel,
    ),
    index('alert_deliveries_due_idx').on(table.status, table.nextAttemptAt),
  ],
)

/** Rounds of background jobs so that several replicas do each job once. */
export const backgroundJobs = pgTable('background_jobs', {
  name: cText('name').primaryKey(),
  run: integer('run').notNull().default(0),
  startedAt: cText('started_at'),
  finished: boolean('finished').notNull().default(true),
  succeededAt: cText('succeeded_at'),
})

/** One-time codes that link a Telegram chat to a recipient across replicas. */
export const telegramCodes = pgTable('telegram_codes', {
  code: cText('code').primaryKey(),
  expiresAt: cText('expires_at').notNull(),
})
