import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core'

export const DEFAULT_GRAPH_ID = 'graph-default'
export const DEFAULT_GRAPH_SLUG = 'default'

export const graphs = sqliteTable('graphs', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  layoutMode: text('layout_mode', {
    enum: ['dagre-lr', 'dagre-tb', 'radial', 'grid', 'focus'],
  })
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
    scope: text('scope', { enum: ['node', 'dependency'] }).notNull(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull(),
    color: text('color'),
    lineWidth: integer('line_width'),
    lineStyle: text('line_style', {
      enum: ['solid', 'dashed', 'dotted', 'double'],
    }),
    animationType: text('animation_type', {
      enum: ['none', 'flow', 'marching', 'pulse', 'beam'],
    }),
    computedRuleJson: text('computed_rule_json'),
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
    scope: text('scope', { enum: ['node', 'dependency'] }).notNull(),
    key: text('key').notNull(),
    label: text('label').notNull(),
    fieldType: text('field_type', {
      enum: ['text', 'number', 'url', 'boolean', 'select'],
    })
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
    type: text('type', {
      enum: ['hard', 'degraded', 'async', 'deployment'],
    }).notNull(),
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
  kind: text('kind', {
    enum: ['outage', 'planned_downtime', 'release'],
  }).notNull(),
  status: text('status', {
    enum: ['active', 'scheduled', 'resolved'],
  }).notNull(),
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
    kind: text('kind', {
      enum: ['created', 'tags', 'fields', 'probe', 'import'],
    }).notNull(),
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
