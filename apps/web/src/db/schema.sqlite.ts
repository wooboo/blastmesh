import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

import type { IncidentTold } from '../domain/alerts'
import {
  ALERT_DELIVERY_CHANNELS,
  ALERT_DELIVERY_STATUSES,
  ALERT_NOTIFICATION_KINDS,
  ALERT_PHASES,
  ALERT_SEVERITIES,
  COMPONENT_HISTORY_KINDS,
  CUSTOM_FIELD_TYPES,
  DEFAULT_GRAPH_ID,
  DEPENDENCY_TYPES,
  DOWNTIME_EVENT_KINDS,
  DOWNTIME_EVENT_STATUSES,
  GRAPH_LAYOUT_MODES,
  TAG_ANIMATION_TYPES,
  TAG_LINE_STYLES,
  TAG_SCOPES,
} from './schema'

export const graphs = sqliteTable('graphs', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  layoutMode: text('layout_mode', { enum: GRAPH_LAYOUT_MODES })
    .notNull()
    .default('dagre-lr'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const tags = sqliteTable(
  'tags',
  {
    id: text('id').primaryKey(),
    graphId: text('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: TAG_SCOPES }).notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    color: text('color'),
    lineWidth: integer('line_width'),
    lineStyle: text('line_style', { enum: TAG_LINE_STYLES }),
    animationType: text('animation_type', { enum: TAG_ANIMATION_TYPES }),
    computedRuleJson: text('computed_rule_json'),
    alertLevel: text('alert_level', { enum: ALERT_SEVERITIES }),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('tags_graph_scope_slug_idx').on(
      table.graphId,
      table.scope,
      table.slug,
    ),
  ],
)

export const customFields = sqliteTable(
  'custom_fields',
  {
    id: text('id').primaryKey(),
    graphId: text('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: TAG_SCOPES }).notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type', { enum: CUSTOM_FIELD_TYPES })
      .notNull()
      .default('text'),
    optionsJson: text('options_json').notNull().default('[]'),
    showOnGraph: integer('show_on_graph', { mode: 'boolean' })
      .notNull()
      .default(false),
    computedRuleJson: text('computed_rule_json'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('custom_fields_graph_scope_key_idx').on(
      table.graphId,
      table.scope,
      table.key,
    ),
  ],
)

export const components = sqliteTable(
  'components',
  {
    id: text('id').primaryKey(),
    graphId: text('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    team: text('team').notNull(),
    ownerGroup: text('owner_group'),
    description: text('description').notNull(),
    tier: integer('tier').notNull().default(1),
    customFieldsJson: text('custom_fields_json').notNull().default('{}'),
    posX: real('pos_x'),
    posY: real('pos_y'),
    /** Nothing is known about the time before. */
    historyFrom: text('history_from'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('components_graph_slug_idx').on(table.graphId, table.slug),
  ],
)

export const componentTags = sqliteTable(
  'component_tags',
  {
    id: text('id').primaryKey(),
    componentId: text('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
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

export const dependencies = sqliteTable(
  'dependencies',
  {
    id: text('id').primaryKey(),
    graphId: text('graph_id')
      .notNull()
      .default(DEFAULT_GRAPH_ID)
      .references(() => graphs.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    targetId: text('target_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    type: text('type', { enum: DEPENDENCY_TYPES }).notNull(),
    impactDescription: text('impact_description').notNull(),
    customFieldsJson: text('custom_fields_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('dependencies_graph_idx').on(table.graphId)],
)

export const dependencyTags = sqliteTable(
  'dependency_tags',
  {
    id: text('id').primaryKey(),
    dependencyId: text('dependency_id')
      .notNull()
      .references(() => dependencies.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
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

export const downtimeEvents = sqliteTable('downtime_events', {
  id: text('id').primaryKey(),
  componentId: text('component_id')
    .notNull()
    .references(() => components.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: DOWNTIME_EVENT_KINDS }).notNull(),
  status: text('status', { enum: DOWNTIME_EVENT_STATUSES }).notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  startsAt: text('starts_at').notNull(),
  endsAt: text('ends_at'),
  externalSource: text('external_source'),
  externalRef: text('external_ref'),
  createdBy: text('created_by').notNull(),
  createdAt: text('created_at').notNull(),
})

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    userSub: text('user_sub').notNull(),
    componentId: text('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    notifyPlanned: integer('notify_planned', { mode: 'boolean' })
      .notNull()
      .default(true),
    notifyUnplanned: integer('notify_unplanned', { mode: 'boolean' })
      .notNull()
      .default(true),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('subscriptions_user_component_idx').on(
      table.userSub,
      table.componentId,
    ),
  ],
)

export const componentHistory = sqliteTable(
  'component_history',
  {
    id: text('id').primaryKey(),
    componentId: text('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: COMPONENT_HISTORY_KINDS }).notNull(),
    actor: text('actor').notNull(),
    tagsAddedJson: text('tags_added_json').notNull().default('[]'),
    tagsRemovedJson: text('tags_removed_json').notNull().default('[]'),
    fieldChangesJson: text('field_changes_json').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('component_history_comp_created_idx').on(
      table.componentId,
      table.createdAt,
    ),
  ],
)

/** One measured value of a component. Samples refer to it by number to stay small. */
export const historySeries = sqliteTable(
  'history_series',
  {
    // Never reused, so samples of a deleted component stay unreachable until they expire.
    id: integer('id').primaryKey({ autoIncrement: true }),
    // No foreign key: graph import deletes and re-inserts components with the same id.
    componentId: text('component_id').notNull(),
    /** Empty for checks that measure nothing. */
    key: text('key').notNull(),
  },
  (table) => [
    uniqueIndex('history_series_comp_key_idx').on(table.componentId, table.key),
  ],
)

export const historyStatuses = sqliteTable('history_statuses', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  slug: text('slug').notNull().unique(),
})

/*
 * The time leads the key of both tables and they have no other index (WITHOUT ROWID, added by hand
 * in the migration). New rows go to the end and expired ones leave as one block at the start, so
 * few pages are written and the freed ones are used again. Rows are never changed afterwards.
 */

/** Every single check. */
export const checks = sqliteTable(
  'checks',
  {
    /** Unix seconds. */
    t: integer('t').notNull(),
    series: integer('series').notNull(),
    value: real('value'),
    status: integer('status'),
  },
  (table) => [primaryKey({ columns: [table.t, table.series] })],
)

/** Averages of the checks over periods of `step` seconds that start at `t`. */
export const checkAverages = sqliteTable(
  'check_averages',
  {
    step: integer('step').notNull(),
    t: integer('t').notNull(),
    series: integer('series').notNull(),
    n: integer('n').notNull(),
    sum: real('sum').notNull(),
    min: real('min').notNull(),
    max: real('max').notNull(),
  },
  (table) => [primaryKey({ columns: [table.step, table.t, table.series] })],
)

/** Settings changed in the app. */
export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value', { mode: 'json' }).notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const tagSchedules = sqliteTable(
  'tag_schedules',
  {
    id: text('id').primaryKey(),
    componentId: text('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    startsAt: text('starts_at').notNull(),
    endsAt: text('ends_at').notNull(),
    externalRef: text('external_ref'),
    cancelledAt: text('cancelled_at'),
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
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
export const alertStates = sqliteTable('alert_states', {
  // No foreign key: graph import deletes and re-inserts components with the same id.
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  phase: text('phase', { enum: ALERT_PHASES }).notNull(),
  severity: text('severity', { enum: ALERT_SEVERITIES })
    .notNull()
    .default('warning'),
  reason: text('reason').notNull(),
  since: text('since').notNull(),
  graceSince: text('grace_since').notNull(),
  firedAt: text('fired_at'),
  recoveringSince: text('recovering_since'),
  suppressedBy: text('suppressed_by'),
  incidentId: text('incident_id'),
  root: integer('root', { mode: 'boolean' }).notNull(),
})

/** Open incidents; members point here through `alert_states.incident_id`. */
export const alertIncidents = sqliteTable('alert_incidents', {
  id: text('id').primaryKey(),
  startedAt: text('started_at').notNull(),
  told: text('told', { mode: 'json' })
    .$type<ReadonlyArray<IncidentTold>>()
    .notNull(),
})

/** Recipients added by an admin. The default one comes from the environment. */
export const alertRecipients = sqliteTable('alert_recipients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  groups: text('groups', { mode: 'json' })
    .$type<ReadonlyArray<string>>()
    .notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  ntfyTopic: text('ntfy_topic'),
  email: text('email'),
  telegramChatId: text('telegram_chat_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/** One message for one recipient. */
export const alertNotifications = sqliteTable(
  'alert_notifications',
  {
    id: text('id').primaryKey(),
    kind: text('kind', { enum: ALERT_NOTIFICATION_KINDS }).notNull(),
    // No foreign key: the history outlives a deleted recipient.
    recipientId: text('recipient_id').notNull(),
    recipientName: text('recipient_name').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    severity: text('priority', { enum: ALERT_SEVERITIES }).notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('alert_notifications_created_idx').on(table.createdAt)],
)

/** Outbox: one row per message and channel, so channels fail independently. */
export const alertDeliveries = sqliteTable(
  'alert_deliveries',
  {
    id: text('id').primaryKey(),
    notificationId: text('notification_id')
      .notNull()
      .references(() => alertNotifications.id, { onDelete: 'cascade' }),
    channel: text('channel', { enum: ALERT_DELIVERY_CHANNELS }).notNull(),
    status: text('status', { enum: ALERT_DELIVERY_STATUSES }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: text('next_attempt_at').notNull(),
    claimedUntil: text('claimed_until'),
    lastError: text('last_error'),
    deliveredAt: text('delivered_at'),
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
export const backgroundJobs = sqliteTable('background_jobs', {
  name: text('name').primaryKey(),
  run: integer('run').notNull().default(0),
  startedAt: text('started_at'),
  finished: integer('finished', { mode: 'boolean' }).notNull().default(true),
  succeededAt: text('succeeded_at'),
})

/** One-time codes that link a Telegram chat to a recipient across replicas. */
export const telegramCodes = sqliteTable('telegram_codes', {
  code: text('code').primaryKey(),
  expiresAt: text('expires_at').notNull(),
})
