import crypto from 'node:crypto'
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm'
import { Context, Effect, Layer } from 'effect'
import { getDb, type AppDatabase } from '@/db/client'
import * as schema from '@/db/schema'
import { defaultAlertLevel } from '@/domain/alert-tags'
import { ConflictError, DbError, NotFoundError } from '@/domain/errors'
import {
  diffCustomFields,
  diffTagSlugs,
  MAX_CHANGES_PER_COMPONENT,
  withoutMeasurements,
} from '@/domain/history'
import type {
  CheckItem,
  ComponentHistoryEntry,
  ComponentHistoryKind,
  ComponentItem,
  ComponentPositionEntry,
  CreateComponentInput,
  CreateCustomFieldInput,
  CreateDependencyInput,
  CreateEventInput,
  CreateGraphInput,
  CreateTagInput,
  CreateTagScheduleInput,
  CustomFieldDef,
  CustomFieldsMap,
  DependencyItem,
  DowntimeEventItem,
  EventStatus,
  FieldChange,
  GraphExportV1,
  GraphItem,
  GraphLayoutMode,
  ImportGraphSummary,
  SubscriptionItem,
  TagItem,
  TagScheduleItem,
  UpdateCustomFieldInput,
  UpdateDependencyInput,
  UpdateGraphInput,
  UpdateTagInput,
  UpdateTagScheduleInput,
} from '@/domain/schema'
import {
  ComputedFieldRuleSchema,
  CustomFieldsMapSchema,
  FieldChangeSchema,
  TagComputedRuleSchema,
  type ComputedFieldRule,
  type TagComputedRule,
} from '@/domain/schema'
import { Schema } from 'effect'
import { listChecks, readSeries, recordCheck } from './measurements'

export interface BlastMeshRepoShape {
  readonly listGraphs: () => Effect.Effect<ReadonlyArray<GraphItem>, DbError>
  readonly getGraphById: (
    id: string,
  ) => Effect.Effect<GraphItem, NotFoundError | DbError>
  readonly getGraphBySlug: (
    slug: string,
  ) => Effect.Effect<GraphItem, NotFoundError | DbError>
  readonly createGraph: (
    input: CreateGraphInput,
  ) => Effect.Effect<GraphItem, ConflictError | DbError>
  readonly updateGraph: (
    input: UpdateGraphInput,
  ) => Effect.Effect<GraphItem, NotFoundError | DbError>
  readonly deleteGraph: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly listTags: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<TagItem>, DbError>
  readonly getTagById: (
    id: string,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly createTag: (
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, ConflictError | DbError>
  readonly updateTag: (
    input: UpdateTagInput,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly deleteTag: (id: string) => Effect.Effect<void, NotFoundError | DbError>
  readonly listCustomFields: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<CustomFieldDef>, DbError>
  readonly createCustomField: (
    input: CreateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, ConflictError | DbError>
  readonly updateCustomField: (
    input: UpdateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, NotFoundError | DbError>
  readonly deleteCustomField: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly listComponents: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<ComponentItem>, DbError>
  readonly getComponentById: (
    id: string,
  ) => Effect.Effect<ComponentItem, NotFoundError | DbError>
  readonly createComponent: (
    input: CreateComponentInput,
  ) => Effect.Effect<ComponentItem, ConflictError | DbError>
  readonly deleteComponent: (id: string) => Effect.Effect<void, DbError>
  readonly saveComponentPositions: (params: {
    readonly graphId: string
    readonly positions: ReadonlyArray<ComponentPositionEntry>
    readonly clearAll?: boolean
    readonly layoutMode?: GraphLayoutMode
  }) => Effect.Effect<void, DbError>
  readonly setComponentTags: (
    componentId: string,
    tagIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, DbError>
  readonly setComponentCustomFields: (
    componentId: string,
    customFields: CustomFieldsMap,
  ) => Effect.Effect<CustomFieldsMap, DbError>
  readonly listDependencies: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<DependencyItem>, DbError>
  readonly getDependencyById: (
    id: string,
  ) => Effect.Effect<DependencyItem, NotFoundError | DbError>
  readonly createDependency: (
    input: CreateDependencyInput & { readonly graphId?: string },
  ) => Effect.Effect<DependencyItem, DbError>
  readonly updateDependency: (
    input: UpdateDependencyInput,
  ) => Effect.Effect<DependencyItem, NotFoundError | DbError>
  readonly deleteDependency: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly setDependencyTags: (
    dependencyId: string,
    tagIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, DbError>
  readonly setDependencyCustomFields: (
    dependencyId: string,
    customFields: CustomFieldsMap,
  ) => Effect.Effect<CustomFieldsMap, DbError>
  readonly listEvents: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<DowntimeEventItem>, DbError>
  readonly getEventById: (
    id: string,
  ) => Effect.Effect<DowntimeEventItem, NotFoundError | DbError>
  readonly createEvent: (
    input: CreateEventInput,
    createdBy: string,
  ) => Effect.Effect<DowntimeEventItem, DbError>
  readonly updateEventStatus: (
    eventId: string,
    status: EventStatus,
  ) => Effect.Effect<DowntimeEventItem, NotFoundError | DbError>
  readonly listTagSchedules: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<TagScheduleItem>, DbError>
  readonly getTagScheduleById: (
    id: string,
  ) => Effect.Effect<TagScheduleItem, NotFoundError | DbError>
  readonly createTagSchedule: (
    input: CreateTagScheduleInput,
    createdBy: string,
  ) => Effect.Effect<TagScheduleItem, DbError>
  readonly updateTagSchedule: (
    input: UpdateTagScheduleInput,
  ) => Effect.Effect<TagScheduleItem, NotFoundError | DbError>
  readonly deleteTagSchedule: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly listSubscriptionsForUser: (
    userSub: string,
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<SubscriptionItem>, DbError>
  readonly upsertSubscription: (params: {
    readonly userSub: string
    readonly componentId: string
    readonly notifyPlanned: boolean
    readonly notifyUnplanned: boolean
  }) => Effect.Effect<SubscriptionItem, DbError>
  readonly deleteSubscription: (
    userSub: string,
    componentId: string,
  ) => Effect.Effect<void, DbError>
  readonly replaceGraph: (
    graph: GraphExportV1,
    actorName: string,
    graphId?: string,
  ) => Effect.Effect<ImportGraphSummary, DbError>
  /** Records what changed. Measurements do not count; `recordCheck` keeps those. */
  readonly recordComponentHistory: (params: {
    readonly componentId: string
    readonly kind: ComponentHistoryKind
    readonly actor: string
    readonly tagsAdded: ReadonlyArray<string>
    readonly tagsRemoved: ReadonlyArray<string>
    readonly fieldChanges: ReadonlyArray<FieldChange>
  }) => Effect.Effect<void, DbError>
  readonly listComponentHistory: (
    componentId: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DbError>
  /** Entries of several components, oldest first, and since when each was recorded. */
  readonly listHistoryOfComponents: (
    componentIds: ReadonlyArray<string>,
    sinceIso: string | null,
  ) => Effect.Effect<
    {
      readonly entries: ReadonlyArray<ComponentHistoryEntry>
      readonly recordedFrom: ReadonlyMap<string, string>
    },
    DbError
  >
  /** Keeps a check with its status, whether or not anything changed. */
  readonly recordCheck: (
    check: Parameters<typeof recordCheck>[1],
  ) => Effect.Effect<void, DbError>
  readonly readSeries: (
    params: Parameters<typeof readSeries>[1],
  ) => Effect.Effect<ReturnType<typeof readSeries>, DbError>
  readonly listChecks: (
    params: Parameters<typeof listChecks>[1],
  ) => Effect.Effect<ReadonlyArray<CheckItem>, DbError>
}

export class BlastMeshRepo extends Context.Service<
  BlastMeshRepo,
  BlastMeshRepoShape
>()('BlastMeshRepo') {}

function parseTagComputedRuleJson(
  raw: string | null,
): TagComputedRule | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return Schema.decodeUnknownSync(TagComputedRuleSchema)(parsed)
  } catch {
    return null
  }
}

function mapTagRow(row: typeof schema.tags.$inferSelect): TagItem {
  return {
    id: row.id,
    scope: row.scope,
    slug: row.slug,
    name: row.name,
    description: row.description,
    color: row.color,
    lineWidth: row.lineWidth,
    lineStyle: row.lineStyle,
    animationType: row.animationType,
    computedRule: parseTagComputedRuleJson(row.computedRuleJson),
    alertLevel: row.alertLevel,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function parseCustomFieldsJson(raw: string): CustomFieldsMap {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Schema.decodeUnknownSync(CustomFieldsMapSchema)(parsed)
  } catch {
    return {}
  }
}

function parseComputedRuleJson(raw: string | null): ComputedFieldRule | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return Schema.decodeUnknownSync(ComputedFieldRuleSchema)(parsed)
  } catch {
    return null
  }
}

function mapTagScheduleRow(
  row: typeof schema.tagSchedules.$inferSelect,
): TagScheduleItem {
  return {
    id: row.id,
    componentId: row.componentId,
    tagId: row.tagId,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    externalRef: row.externalRef,
    cancelledAt: row.cancelledAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapCustomFieldRow(
  row: typeof schema.customFields.$inferSelect,
): CustomFieldDef {
  let options: Array<string> = []
  try {
    const parsed = JSON.parse(row.optionsJson) as unknown
    if (Array.isArray(parsed)) {
      options = parsed.filter((v): v is string => typeof v === 'string')
    }
  } catch {
    options = []
  }
  return {
    id: row.id,
    scope: row.scope,
    key: row.key,
    label: row.label,
    fieldType: row.fieldType,
    options,
    showOnGraph: row.showOnGraph,
    computedRule: parseComputedRuleJson(row.computedRuleJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapGraphRow(row: typeof schema.graphs.$inferSelect): GraphItem {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    layoutMode: row.layoutMode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapComponentRow(
  row: typeof schema.components.$inferSelect,
  tagIds: ReadonlyArray<string>,
): ComponentItem {
  return {
    id: row.id,
    graphId: row.graphId,
    slug: row.slug,
    name: row.name,
    team: row.team,
    ownerGroup: row.ownerGroup,
    description: row.description,
    tier: row.tier,
    tagIds,
    customFields: parseCustomFieldsJson(row.customFieldsJson),
    posX: row.posX,
    posY: row.posY,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function mapDependencyRow(
  row: typeof schema.dependencies.$inferSelect,
  tagIds: ReadonlyArray<string>,
): DependencyItem {
  return {
    id: row.id,
    sourceId: row.sourceId,
    targetId: row.targetId,
    type: row.type,
    impactDescription: row.impactDescription,
    tagIds,
    customFields: parseCustomFieldsJson(row.customFieldsJson),
    createdAt: row.createdAt,
  }
}

function mapEventRow(
  row: typeof schema.downtimeEvents.$inferSelect,
): DowntimeEventItem {
  return {
    id: row.id,
    componentId: row.componentId,
    kind: row.kind,
    status: row.status,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    externalSource: row.externalSource,
    externalRef: row.externalRef,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  }
}

function mapSubscriptionRow(
  row: typeof schema.subscriptions.$inferSelect,
): SubscriptionItem {
  return {
    id: row.id,
    userSub: row.userSub,
    componentId: row.componentId,
    notifyPlanned: row.notifyPlanned,
    notifyUnplanned: row.notifyUnplanned,
    createdAt: row.createdAt,
  }
}

function parseStringArrayJson(raw: string): ReadonlyArray<string> {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === 'string')
    }
    return []
  } catch {
    return []
  }
}

function parseFieldChangesJson(raw: string): ReadonlyArray<FieldChange> {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Schema.decodeUnknownSync(Schema.Array(FieldChangeSchema))(parsed)
  } catch {
    return []
  }
}

function mapHistoryRow(
  row: typeof schema.componentHistory.$inferSelect,
): ComponentHistoryEntry {
  return {
    id: row.id,
    componentId: row.componentId,
    kind: row.kind,
    actor: row.actor,
    tagsAdded: parseStringArrayJson(row.tagsAddedJson),
    tagsRemoved: parseStringArrayJson(row.tagsRemovedJson),
    fieldChanges: withoutMeasurements(parseFieldChangesJson(row.fieldChangesJson)),
    createdAt: row.createdAt,
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.message.includes('UNIQUE constraint failed')
}

export function makeSqliteRepo(db: AppDatabase): BlastMeshRepoShape {
  return {
    listGraphs: () =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.graphs)
            .orderBy(asc(schema.graphs.createdAt), asc(schema.graphs.name))
            .all()
            .map(mapGraphRow),
        catch: (cause) =>
          new DbError({ message: 'Failed to list graphs', cause }),
      }),

    getGraphById: (id) =>
      Effect.try({
        try: () =>
          db.select().from(schema.graphs).where(eq(schema.graphs.id, id)).get(),
        catch: (cause) =>
          new DbError({ message: 'Failed to load graph', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapGraphRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Graph', id })),
        ),
      ),

    getGraphBySlug: (slug) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.graphs)
            .where(eq(schema.graphs.slug, slug))
            .get(),
        catch: (cause) =>
          new DbError({ message: 'Failed to load graph', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapGraphRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Graph', id: slug })),
        ),
      ),

    createGraph: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `graph-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            slug: input.slug,
            name: input.name,
            description: input.description,
            layoutMode: 'dagre-lr' as const,
            createdAt: now,
            updatedAt: now,
          }
          db.insert(schema.graphs).values(row).run()
          return mapGraphRow(row)
        },
        catch: (cause) =>
          isUniqueConstraintError(cause)
            ? new ConflictError({
                message: `Graph with slug "${input.slug}" already exists.`,
              })
            : new DbError({ message: 'Failed to create graph', cause }),
      }),

    updateGraph: (input) =>
      Effect.try({
        try: () => {
          const existing = db
            .select()
            .from(schema.graphs)
            .where(eq(schema.graphs.id, input.id))
            .get()
          if (!existing) return null
          const now = new Date().toISOString()
          db.update(schema.graphs)
            .set({
              name: input.name !== undefined ? input.name : existing.name,
              description:
                input.description !== undefined
                  ? input.description
                  : existing.description,
              layoutMode:
                input.layoutMode !== undefined
                  ? input.layoutMode
                  : existing.layoutMode,
              updatedAt: now,
            })
            .where(eq(schema.graphs.id, input.id))
            .run()
          return db
            .select()
            .from(schema.graphs)
            .where(eq(schema.graphs.id, input.id))
            .get()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update graph', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapGraphRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Graph', id: input.id })),
        ),
      ),

    deleteGraph: (id) =>
      Effect.try({
        try: () => {
          const existing = db
            .select({ id: schema.graphs.id })
            .from(schema.graphs)
            .where(eq(schema.graphs.id, id))
            .get()
          if (!existing) return false
          db.transaction((tx) => {
            tx.delete(schema.dependencies)
              .where(eq(schema.dependencies.graphId, id))
              .run()
            tx.delete(schema.components)
              .where(eq(schema.components.graphId, id))
              .run()
            tx.delete(schema.tags).where(eq(schema.tags.graphId, id)).run()
            tx.delete(schema.customFields)
              .where(eq(schema.customFields.graphId, id))
              .run()
            tx.delete(schema.graphs).where(eq(schema.graphs.id, id)).run()
          })
          return true
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete graph', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Graph', id })),
        ),
      ),

    listTags: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.tags)
            .where(eq(schema.tags.graphId, graphId))
            .orderBy(asc(schema.tags.scope), asc(schema.tags.name))
            .all()
            .map(mapTagRow),
        catch: (cause) => new DbError({ message: 'Failed to list tags', cause }),
      }),

    getTagById: (id) =>
      Effect.try({
        try: () =>
          db.select().from(schema.tags).where(eq(schema.tags.id, id)).get(),
        catch: (cause) => new DbError({ message: 'Failed to load tag', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapTagRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Tag', id })),
        ),
      ),

    createTag: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `tag-${input.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            graphId: input.graphId ?? schema.DEFAULT_GRAPH_ID,
            scope: input.scope,
            slug: input.slug,
            name: input.name,
            description: input.description,
            color: input.color,
            lineWidth: input.lineWidth,
            lineStyle: input.lineStyle,
            animationType: input.animationType,
            computedRuleJson: input.computedRule
              ? JSON.stringify(input.computedRule)
              : null,
            alertLevel:
              input.alertLevel === undefined && input.scope === 'node'
                ? defaultAlertLevel(input.slug)
                : (input.alertLevel ?? null),
            createdAt: now,
            updatedAt: now,
          }
          db.insert(schema.tags).values(row).run()
          return mapTagRow(row)
        },
        catch: (cause) =>
          isUniqueConstraintError(cause)
            ? new ConflictError({
                message: `Tag "${input.slug}" already exists in ${input.scope} tags.`,
              })
            : new DbError({ message: 'Failed to create tag', cause }),
      }),

    updateTag: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          db.update(schema.tags)
            .set({
              name: input.name,
              description: input.description,
              color: input.color,
              lineWidth: input.lineWidth,
              lineStyle: input.lineStyle,
              animationType: input.animationType,
              computedRuleJson: input.computedRule
                ? JSON.stringify(input.computedRule)
                : null,
              alertLevel: input.alertLevel,
              updatedAt: now,
            })
            .where(eq(schema.tags.id, input.id))
            .run()
          return db
            .select()
            .from(schema.tags)
            .where(eq(schema.tags.id, input.id))
            .get()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update tag', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapTagRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Tag', id: input.id })),
        ),
      ),

    deleteTag: (id) =>
      Effect.try({
        try: () => {
          const existing = db
            .select({ id: schema.tags.id })
            .from(schema.tags)
            .where(eq(schema.tags.id, id))
            .get()
          if (!existing) return false
          db.delete(schema.tags).where(eq(schema.tags.id, id)).run()
          return true
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete tag', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Tag', id })),
        ),
      ),

    listCustomFields: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.customFields)
            .where(eq(schema.customFields.graphId, graphId))
            .orderBy(
              asc(schema.customFields.scope),
              asc(schema.customFields.label),
            )
            .all()
            .map(mapCustomFieldRow),
        catch: (cause) =>
          new DbError({ message: 'Failed to list custom fields', cause }),
      }),

    createCustomField: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `cf-${input.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            graphId: input.graphId ?? schema.DEFAULT_GRAPH_ID,
            scope: input.scope,
            key: input.key,
            label: input.label,
            fieldType: input.fieldType,
            optionsJson: JSON.stringify(input.options),
            showOnGraph: input.showOnGraph,
            computedRuleJson: input.computedRule
              ? JSON.stringify(input.computedRule)
              : null,
            createdAt: now,
            updatedAt: now,
          }
          db.insert(schema.customFields).values(row).run()
          return mapCustomFieldRow(row)
        },
        catch: (cause) =>
          isUniqueConstraintError(cause)
            ? new ConflictError({
                message: `Custom field "${input.key}" already exists for ${input.scope}s.`,
              })
            : new DbError({ message: 'Failed to create custom field', cause }),
      }),

    updateCustomField: (input) =>
      Effect.try({
        try: () => {
          const existing = db
            .select()
            .from(schema.customFields)
            .where(eq(schema.customFields.id, input.id))
            .get()
          if (!existing) return null
          const now = new Date().toISOString()
          db.update(schema.customFields)
            .set({
              label: input.label !== undefined ? input.label : existing.label,
              showOnGraph:
                input.showOnGraph !== undefined
                  ? input.showOnGraph
                  : existing.showOnGraph,
              computedRuleJson:
                input.computedRule !== undefined
                  ? input.computedRule
                    ? JSON.stringify(input.computedRule)
                    : null
                  : existing.computedRuleJson,
              updatedAt: now,
            })
            .where(eq(schema.customFields.id, input.id))
            .run()
          return db
            .select()
            .from(schema.customFields)
            .where(eq(schema.customFields.id, input.id))
            .get()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update custom field', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapCustomFieldRow(row))
            : Effect.fail(
                new NotFoundError({ entity: 'CustomField', id: input.id }),
              ),
        ),
      ),

    deleteCustomField: (id) =>
      Effect.try({
        try: () => {
          const existing = db
            .select({ id: schema.customFields.id })
            .from(schema.customFields)
            .where(eq(schema.customFields.id, id))
            .get()
          if (!existing) return false
          db.delete(schema.customFields)
            .where(eq(schema.customFields.id, id))
            .run()
          return true
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete custom field', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'CustomField', id })),
        ),
      ),

    listComponents: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const rows = db
            .select()
            .from(schema.components)
            .where(eq(schema.components.graphId, graphId))
            .all()
          const compIds = rows.map((r) => r.id)
          const joinRows =
            compIds.length > 0
              ? db
                  .select()
                  .from(schema.componentTags)
                  .where(inArray(schema.componentTags.componentId, compIds))
                  .all()
              : []
          const tagsByComp = new Map<string, Array<string>>()
          for (const j of joinRows) {
            const list = tagsByComp.get(j.componentId) ?? []
            list.push(j.tagId)
            tagsByComp.set(j.componentId, list)
          }
          return rows.map((r) =>
            mapComponentRow(r, tagsByComp.get(r.id) ?? []),
          )
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list components', cause }),
      }),

    getComponentById: (id) =>
      Effect.try({
        try: () => {
          const row = db
            .select()
            .from(schema.components)
            .where(eq(schema.components.id, id))
            .get()
          if (!row) return null
          const joinRows = db
            .select({ tagId: schema.componentTags.tagId })
            .from(schema.componentTags)
            .where(eq(schema.componentTags.componentId, id))
            .all()
          return mapComponentRow(
            row,
            joinRows.map((j) => j.tagId),
          )
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to load component', cause }),
      }).pipe(
        Effect.flatMap((item) =>
          item
            ? Effect.succeed(item)
            : Effect.fail(new NotFoundError({ entity: 'Component', id })),
        ),
      ),

    createComponent: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `cmp-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            graphId: input.graphId ?? schema.DEFAULT_GRAPH_ID,
            slug: input.slug,
            name: input.name,
            team: input.team,
            ownerGroup: input.ownerGroup,
            description: input.description,
            tier: input.tier,
            customFieldsJson: JSON.stringify(input.customFields),
            posX: null,
            posY: null,
            historyFrom: now,
            createdAt: now,
            updatedAt: now,
          }
          const uniqueTags = Array.from(new Set(input.tagIds))
          db.transaction((tx) => {
            tx.insert(schema.components).values(row).run()
            if (uniqueTags.length > 0) {
              tx.insert(schema.componentTags)
                .values(
                  uniqueTags.map((tagId) => ({
                    id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                    componentId: id,
                    tagId,
                  })),
                )
                .run()
            }
          })
          return mapComponentRow(row, uniqueTags)
        },
        catch: (cause) =>
          isUniqueConstraintError(cause)
            ? new ConflictError({
                message: `Component with slug "${input.slug}" already exists.`,
              })
            : new DbError({ message: 'Failed to create component', cause }),
      }),

    deleteComponent: (id) =>
      Effect.try({
        try: () => {
          // Edges, tags, events, history and schedules go with it (ON DELETE CASCADE).
          db.delete(schema.components).where(eq(schema.components.id, id)).run()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete component', cause }),
      }),

    saveComponentPositions: (params) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          db.transaction((tx) => {
            if (params.clearAll) {
              tx.update(schema.components)
                .set({ posX: null, posY: null })
                .where(eq(schema.components.graphId, params.graphId))
                .run()
            }
            for (const pos of params.positions) {
              tx.update(schema.components)
                .set({ posX: pos.x, posY: pos.y })
                .where(
                  and(
                    eq(schema.components.id, pos.componentId),
                    eq(schema.components.graphId, params.graphId),
                  ),
                )
                .run()
            }
            if (params.layoutMode) {
              tx.update(schema.graphs)
                .set({ layoutMode: params.layoutMode, updatedAt: now })
                .where(eq(schema.graphs.id, params.graphId))
                .run()
            }
          })
        },
        catch: (cause) =>
          new DbError({
            message: 'Failed to save component positions',
            cause,
          }),
      }),

    setComponentTags: (componentId, tagIds) =>
      Effect.try({
        try: () => {
          const uniqueTags = Array.from(new Set(tagIds))
          db.transaction((tx) => {
            tx.delete(schema.componentTags)
              .where(eq(schema.componentTags.componentId, componentId))
              .run()
            if (uniqueTags.length > 0) {
              tx.insert(schema.componentTags)
                .values(
                  uniqueTags.map((tagId) => ({
                    id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                    componentId,
                    tagId,
                  })),
                )
                .run()
            }
          })
          return uniqueTags
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update component tags', cause }),
      }),

    setComponentCustomFields: (componentId, customFields) =>
      Effect.try({
        try: () => {
          db.update(schema.components)
            .set({
              customFieldsJson: JSON.stringify(customFields),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(schema.components.id, componentId))
            .run()
          return customFields
        },
        catch: (cause) =>
          new DbError({
            message: 'Failed to update component custom fields',
            cause,
          }),
      }),

    listDependencies: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const rows = db
            .select()
            .from(schema.dependencies)
            .where(eq(schema.dependencies.graphId, graphId))
            .all()
          const depIds = rows.map((r) => r.id)
          const joinRows =
            depIds.length > 0
              ? db
                  .select()
                  .from(schema.dependencyTags)
                  .where(inArray(schema.dependencyTags.dependencyId, depIds))
                  .all()
              : []
          const tagsByDep = new Map<string, Array<string>>()
          for (const j of joinRows) {
            const list = tagsByDep.get(j.dependencyId) ?? []
            list.push(j.tagId)
            tagsByDep.set(j.dependencyId, list)
          }
          return rows.map((r) =>
            mapDependencyRow(r, tagsByDep.get(r.id) ?? []),
          )
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list dependencies', cause }),
      }),

    getDependencyById: (id) =>
      Effect.try({
        try: () => {
          const row = db
            .select()
            .from(schema.dependencies)
            .where(eq(schema.dependencies.id, id))
            .get()
          if (!row) return null
          const joinRows = db
            .select({ tagId: schema.dependencyTags.tagId })
            .from(schema.dependencyTags)
            .where(eq(schema.dependencyTags.dependencyId, id))
            .all()
          return mapDependencyRow(
            row,
            joinRows.map((j) => j.tagId),
          )
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to load dependency', cause }),
      }).pipe(
        Effect.flatMap((item) =>
          item
            ? Effect.succeed(item)
            : Effect.fail(new NotFoundError({ entity: 'Dependency', id })),
        ),
      ),

    createDependency: (input) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `dep-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            graphId: input.graphId ?? schema.DEFAULT_GRAPH_ID,
            sourceId: input.sourceId,
            targetId: input.targetId,
            type: input.type,
            impactDescription: input.impactDescription,
            customFieldsJson: JSON.stringify(input.customFields),
            createdAt: now,
          }
          const uniqueTags = Array.from(new Set(input.tagIds))
          db.transaction((tx) => {
            tx.insert(schema.dependencies).values(row).run()
            if (uniqueTags.length > 0) {
              tx.insert(schema.dependencyTags)
                .values(
                  uniqueTags.map((tagId) => ({
                    id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                    dependencyId: id,
                    tagId,
                  })),
                )
                .run()
            }
          })
          return mapDependencyRow(row, uniqueTags)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to create dependency', cause }),
      }),

    updateDependency: (input) =>
      Effect.try({
        try: () => {
          const existing = db
            .select()
            .from(schema.dependencies)
            .where(eq(schema.dependencies.id, input.id))
            .get()
          if (!existing) return null
          db.update(schema.dependencies)
            .set({
              type: input.type,
              impactDescription: input.impactDescription,
            })
            .where(eq(schema.dependencies.id, input.id))
            .run()
          const joinRows = db
            .select({ tagId: schema.dependencyTags.tagId })
            .from(schema.dependencyTags)
            .where(eq(schema.dependencyTags.dependencyId, input.id))
            .all()
          return mapDependencyRow(
            {
              ...existing,
              type: input.type,
              impactDescription: input.impactDescription,
            },
            joinRows.map((j) => j.tagId),
          )
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update dependency', cause }),
      }).pipe(
        Effect.flatMap((item) =>
          item
            ? Effect.succeed(item)
            : Effect.fail(new NotFoundError({ entity: 'Dependency', id: input.id })),
        ),
      ),

    deleteDependency: (id) =>
      Effect.try({
        try: () => {
          const existing = db
            .select({ id: schema.dependencies.id })
            .from(schema.dependencies)
            .where(eq(schema.dependencies.id, id))
            .get()
          if (!existing) return false
          db.delete(schema.dependencies)
            .where(eq(schema.dependencies.id, id))
            .run()
          return true
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete dependency', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Dependency', id })),
        ),
      ),

    setDependencyTags: (dependencyId, tagIds) =>
      Effect.try({
        try: () => {
          const uniqueTags = Array.from(new Set(tagIds))
          db.transaction((tx) => {
            tx.delete(schema.dependencyTags)
              .where(eq(schema.dependencyTags.dependencyId, dependencyId))
              .run()
            if (uniqueTags.length > 0) {
              tx.insert(schema.dependencyTags)
                .values(
                  uniqueTags.map((tagId) => ({
                    id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                    dependencyId,
                    tagId,
                  })),
                )
                .run()
            }
          })
          return uniqueTags
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update dependency tags', cause }),
      }),

    setDependencyCustomFields: (dependencyId, customFields) =>
      Effect.try({
        try: () => {
          db.update(schema.dependencies)
            .set({
              customFieldsJson: JSON.stringify(customFields),
            })
            .where(eq(schema.dependencies.id, dependencyId))
            .run()
          return customFields
        },
        catch: (cause) =>
          new DbError({
            message: 'Failed to update dependency custom fields',
            cause,
          }),
      }),

    listEvents: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const compIds = db
            .select({ id: schema.components.id })
            .from(schema.components)
            .where(eq(schema.components.graphId, graphId))
            .all()
            .map((r) => r.id)
          if (compIds.length === 0) return []
          return db
            .select()
            .from(schema.downtimeEvents)
            .where(inArray(schema.downtimeEvents.componentId, compIds))
            .orderBy(desc(schema.downtimeEvents.startsAt))
            .all()
            .map(mapEventRow)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list events', cause }),
      }),

    getEventById: (id) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.downtimeEvents)
            .where(eq(schema.downtimeEvents.id, id))
            .get(),
        catch: (cause) =>
          new DbError({ message: 'Failed to load event', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapEventRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Event', id })),
        ),
      ),

    createEvent: (input, createdBy) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const id = `evt-${crypto.randomUUID().slice(0, 8)}`
          const row = {
            id,
            componentId: input.componentId,
            kind: input.kind,
            status: input.status,
            title: input.title,
            description: input.description,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            externalSource: input.externalSource,
            externalRef: input.externalRef,
            createdBy,
            createdAt: now,
          }
          db.insert(schema.downtimeEvents).values(row).run()
          return row
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to create event', cause }),
      }),

    updateEventStatus: (eventId, status) =>
      Effect.try({
        try: () => {
          db.update(schema.downtimeEvents)
            .set({ status })
            .where(eq(schema.downtimeEvents.id, eventId))
            .run()
          return db
            .select()
            .from(schema.downtimeEvents)
            .where(eq(schema.downtimeEvents.id, eventId))
            .get()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update event status', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapEventRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Event', id: eventId })),
        ),
      ),

    listSubscriptionsForUser: (userSub, graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const compIds = db
            .select({ id: schema.components.id })
            .from(schema.components)
            .where(eq(schema.components.graphId, graphId))
            .all()
            .map((r) => r.id)
          if (compIds.length === 0) return []
          return db
            .select()
            .from(schema.subscriptions)
            .where(
              and(
                eq(schema.subscriptions.userSub, userSub),
                inArray(schema.subscriptions.componentId, compIds),
              ),
            )
            .all()
            .map(mapSubscriptionRow)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list subscriptions', cause }),
      }),

    upsertSubscription: (params) =>
      Effect.try({
        try: () => {
          const existing = db
            .select()
            .from(schema.subscriptions)
            .where(
              and(
                eq(schema.subscriptions.userSub, params.userSub),
                eq(schema.subscriptions.componentId, params.componentId),
              ),
            )
            .get()

          if (existing) {
            db.update(schema.subscriptions)
              .set({
                notifyPlanned: params.notifyPlanned,
                notifyUnplanned: params.notifyUnplanned,
              })
              .where(eq(schema.subscriptions.id, existing.id))
              .run()
            return {
              ...mapSubscriptionRow(existing),
              notifyPlanned: params.notifyPlanned,
              notifyUnplanned: params.notifyUnplanned,
            }
          }

          const row = {
            id: `sub-${crypto.randomUUID().slice(0, 8)}`,
            userSub: params.userSub,
            componentId: params.componentId,
            notifyPlanned: params.notifyPlanned,
            notifyUnplanned: params.notifyUnplanned,
            createdAt: new Date().toISOString(),
          }
          db.insert(schema.subscriptions).values(row).run()
          return row
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to save subscription', cause }),
      }),

    deleteSubscription: (userSub, componentId) =>
      Effect.try({
        try: () => {
          db.delete(schema.subscriptions)
            .where(
              and(
                eq(schema.subscriptions.userSub, userSub),
                eq(schema.subscriptions.componentId, componentId),
              ),
            )
            .run()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete subscription', cause }),
      }),

    replaceGraph: (graph, actorName, graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()

          return db.transaction((tx) => {
            // Preserve existing component IDs, positions, snapshots, history, subscriptions, and (optionally) events by slug for this graph only
            const existingComponents = tx
              .select()
              .from(schema.components)
              .where(eq(schema.components.graphId, graphId))
              .all()
            const existingCompIds = existingComponents.map((c) => c.id)
            const existingTags = tx
              .select()
              .from(schema.tags)
              .where(eq(schema.tags.graphId, graphId))
              .all()
            const existingDeps = tx
              .select({ id: schema.dependencies.id })
              .from(schema.dependencies)
              .where(eq(schema.dependencies.graphId, graphId))
              .all()
            const existingDepIds = existingDeps.map((d) => d.id)
            const existingCompTags =
              existingCompIds.length > 0
                ? tx
                    .select()
                    .from(schema.componentTags)
                    .where(inArray(schema.componentTags.componentId, existingCompIds))
                    .all()
                : []
            const oldTagSlugById = new Map(existingTags.map((t) => [t.id, t.slug]))
            const oldTagSlugsByCompId = new Map<string, Array<string>>()
            for (const ct of existingCompTags) {
              const slug = oldTagSlugById.get(ct.tagId)
              if (!slug) continue
              const list = oldTagSlugsByCompId.get(ct.componentId) ?? []
              list.push(slug)
              oldTagSlugsByCompId.set(ct.componentId, list)
            }

            const oldIdToSlug = new Map(
              existingComponents.map((c) => [c.id, c.slug]),
            )
            const oldSlugToId = new Map(
              existingComponents.map((c) => [c.slug, c.id]),
            )
            const oldPosBySlug = new Map(
              existingComponents.map((c) => [
                c.slug,
                { posX: c.posX, posY: c.posY, historyFrom: c.historyFrom },
              ]),
            )
            const oldStateBySlug = new Map(
              existingComponents.map((c) => [
                c.slug,
                {
                  tags: oldTagSlugsByCompId.get(c.id) ?? [],
                  customFields: parseCustomFieldsJson(c.customFieldsJson),
                },
              ]),
            )

            const existingHistory =
              existingCompIds.length > 0
                ? tx
                    .select()
                    .from(schema.componentHistory)
                    .where(
                      inArray(
                        schema.componentHistory.componentId,
                        existingCompIds,
                      ),
                    )
                    .all()
                    .map((h) => ({
                      ...h,
                      componentSlug: oldIdToSlug.get(h.componentId) ?? null,
                    }))
                    .filter((h) => h.componentSlug !== null)
                : []

            const existingSubs =
              existingCompIds.length > 0
                ? tx
                    .select()
                    .from(schema.subscriptions)
                    .where(
                      inArray(
                        schema.subscriptions.componentId,
                        existingCompIds,
                      ),
                    )
                    .all()
                    .map((s) => ({
                      ...s,
                      componentSlug: oldIdToSlug.get(s.componentId) ?? null,
                    }))
                    .filter((s) => s.componentSlug !== null)
                : []

            const existingEvents =
              graph.events === null && existingCompIds.length > 0
                ? tx
                    .select()
                    .from(schema.downtimeEvents)
                    .where(
                      inArray(
                        schema.downtimeEvents.componentId,
                        existingCompIds,
                      ),
                    )
                    .all()
                    .map((e) => ({
                      ...e,
                      componentSlug: oldIdToSlug.get(e.componentId) ?? null,
                    }))
                    .filter((e) => e.componentSlug !== null)
                : []

            const existingSchedules =
              graph.tagSchedules === undefined && existingCompIds.length > 0
                ? tx
                    .select()
                    .from(schema.tagSchedules)
                    .where(
                      inArray(
                        schema.tagSchedules.componentId,
                        existingCompIds,
                      ),
                    )
                    .all()
                    .map((s) => ({
                      ...s,
                      componentSlug: oldIdToSlug.get(s.componentId) ?? null,
                      tagSlug: oldTagSlugById.get(s.tagId) ?? null,
                    }))
                    .filter(
                      (s) => s.componentSlug !== null && s.tagSlug !== null,
                    )
                : []

            // Clear only this graph's rows in foreign-key-safe order
            if (existingCompIds.length > 0) {
              tx.delete(schema.componentHistory)
                .where(
                  inArray(schema.componentHistory.componentId, existingCompIds),
                )
                .run()
              tx.delete(schema.tagSchedules)
                .where(
                  inArray(schema.tagSchedules.componentId, existingCompIds),
                )
                .run()
              tx.delete(schema.componentTags)
                .where(
                  inArray(schema.componentTags.componentId, existingCompIds),
                )
                .run()
              tx.delete(schema.downtimeEvents)
                .where(
                  inArray(schema.downtimeEvents.componentId, existingCompIds),
                )
                .run()
              tx.delete(schema.subscriptions)
                .where(
                  inArray(schema.subscriptions.componentId, existingCompIds),
                )
                .run()
            }
            if (existingDepIds.length > 0) {
              tx.delete(schema.dependencyTags)
                .where(inArray(schema.dependencyTags.dependencyId, existingDepIds))
                .run()
            }
            tx.delete(schema.dependencies)
              .where(eq(schema.dependencies.graphId, graphId))
              .run()
            tx.delete(schema.components)
              .where(eq(schema.components.graphId, graphId))
              .run()
            tx.delete(schema.tags)
              .where(eq(schema.tags.graphId, graphId))
              .run()
            tx.delete(schema.customFields)
              .where(eq(schema.customFields.graphId, graphId))
              .run()

            // 1. Insert tags
            const nodeTagIdBySlug = new Map<string, string>()
            const depTagIdBySlug = new Map<string, string>()
            for (const tag of graph.tags) {
              const id = `tag-${tag.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
              tx.insert(schema.tags)
                .values({
                  id,
                  graphId,
                  scope: tag.scope,
                  slug: tag.slug,
                  name: tag.name,
                  description: tag.description,
                  color: tag.color,
                  lineWidth: tag.lineWidth,
                  lineStyle: tag.lineStyle,
                  animationType: tag.animationType,
                  computedRuleJson: tag.computedRule
                    ? JSON.stringify(tag.computedRule)
                    : null,
                  alertLevel: tag.alertLevel,
                  createdAt: now,
                  updatedAt: now,
                })
                .run()
              if (tag.scope === 'node') {
                nodeTagIdBySlug.set(tag.slug, id)
              } else {
                depTagIdBySlug.set(tag.slug, id)
              }
            }

            // 2. Insert custom field definitions
            for (const field of graph.customFields) {
              const id = `cf-${field.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
              tx.insert(schema.customFields)
                .values({
                  id,
                  graphId,
                  scope: field.scope,
                  key: field.key,
                  label: field.label,
                  fieldType: field.fieldType,
                  optionsJson: JSON.stringify(field.options),
                  showOnGraph: field.showOnGraph,
                  computedRuleJson: field.computedRule
                    ? JSON.stringify(field.computedRule)
                    : null,
                  createdAt: now,
                  updatedAt: now,
                })
                .run()
            }

            // 3. Insert components and component tags
            const compIdBySlug = new Map<string, string>()
            for (const comp of graph.components) {
              const id =
                oldSlugToId.get(comp.slug) ??
                `cmp-${crypto.randomUUID().slice(0, 8)}`
              const prevPos = oldPosBySlug.get(comp.slug)
              compIdBySlug.set(comp.slug, id)
              tx.insert(schema.components)
                .values({
                  id,
                  graphId,
                  slug: comp.slug,
                  name: comp.name,
                  team: comp.team,
                  ownerGroup: comp.ownerGroup,
                  description: comp.description,
                  tier: comp.tier,
                  customFieldsJson: JSON.stringify(comp.customFields),
                  posX: prevPos?.posX ?? null,
                  posY: prevPos?.posY ?? null,
                  historyFrom: prevPos?.historyFrom ?? now,
                  createdAt: now,
                  updatedAt: now,
                })
                .run()

              const uniqueTagSlugs = Array.from(new Set(comp.tags))
              for (const tagSlug of uniqueTagSlugs) {
                const tagId = nodeTagIdBySlug.get(tagSlug)
                if (!tagId) continue
                tx.insert(schema.componentTags)
                  .values({
                    id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                    componentId: id,
                    tagId,
                  })
                  .run()
              }
            }

            // 4. Insert dependencies and dependency tags
            for (const dep of graph.dependencies) {
              const sourceId = compIdBySlug.get(dep.source)
              const targetId = compIdBySlug.get(dep.target)
              if (!sourceId || !targetId) continue
              const depId = `dep-${crypto.randomUUID().slice(0, 8)}`
              tx.insert(schema.dependencies)
                .values({
                  id: depId,
                  graphId,
                  sourceId,
                  targetId,
                  type: dep.type,
                  impactDescription: dep.impactDescription,
                  customFieldsJson: JSON.stringify(dep.customFields),
                  createdAt: now,
                })
                .run()

              const uniqueTagSlugs = Array.from(new Set(dep.tags))
              for (const tagSlug of uniqueTagSlugs) {
                const tagId = depTagIdBySlug.get(tagSlug)
                if (!tagId) continue
                tx.insert(schema.dependencyTags)
                  .values({
                    id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                    dependencyId: depId,
                    tagId,
                  })
                  .run()
              }
            }

            // 5. Insert events (imported or preserved)
            let eventCount = 0
            if (graph.events !== null) {
              for (const evt of graph.events) {
                const componentId = compIdBySlug.get(evt.component)
                if (!componentId) continue
                tx.insert(schema.downtimeEvents)
                  .values({
                    id: `evt-${crypto.randomUUID().slice(0, 8)}`,
                    componentId,
                    kind: evt.kind,
                    status: evt.status,
                    title: evt.title,
                    description: evt.description,
                    startsAt: evt.startsAt,
                    endsAt: evt.endsAt,
                    externalSource: evt.externalSource,
                    externalRef: evt.externalRef,
                    createdBy: actorName,
                    createdAt: now,
                  })
                  .run()
                eventCount += 1
              }
            } else {
              for (const evt of existingEvents) {
                if (!evt.componentSlug) continue
                const componentId = compIdBySlug.get(evt.componentSlug)
                if (!componentId) continue
                tx.insert(schema.downtimeEvents)
                  .values({
                    id: evt.id,
                    componentId,
                    kind: evt.kind,
                    status: evt.status,
                    title: evt.title,
                    description: evt.description,
                    startsAt: evt.startsAt,
                    endsAt: evt.endsAt,
                    externalSource: evt.externalSource,
                    externalRef: evt.externalRef,
                    createdBy: evt.createdBy,
                    createdAt: evt.createdAt,
                  })
                  .run()
                eventCount += 1
              }
            }

            // 6. Restore user subscriptions for surviving components
            let preservedSubscriptions = 0
            for (const sub of existingSubs) {
              if (!sub.componentSlug) continue
              const componentId = compIdBySlug.get(sub.componentSlug)
              if (!componentId) continue
              tx.insert(schema.subscriptions)
                .values({
                  id: sub.id,
                  userSub: sub.userSub,
                  componentId,
                  notifyPlanned: sub.notifyPlanned,
                  notifyUnplanned: sub.notifyUnplanned,
                  createdAt: sub.createdAt,
                })
                .run()
              preservedSubscriptions += 1
            }

            // 7. Restore history for surviving components + log import diffs
            for (const h of existingHistory) {
              if (!h.componentSlug) continue
              const componentId = compIdBySlug.get(h.componentSlug)
              if (!componentId) continue
              tx.insert(schema.componentHistory)
                .values({
                  id: h.id,
                  componentId,
                  kind: h.kind,
                  actor: h.actor,
                  tagsAddedJson: h.tagsAddedJson,
                  tagsRemovedJson: h.tagsRemovedJson,
                  fieldChangesJson: h.fieldChangesJson,
                  createdAt: h.createdAt,
                })
                .run()
            }

            for (const comp of graph.components) {
              const componentId = compIdBySlug.get(comp.slug)
              if (!componentId) continue
              const prev = oldStateBySlug.get(comp.slug)
              if (!prev) {
                const fieldChanges = withoutMeasurements(
                  diffCustomFields({}, comp.customFields),
                )
                if (comp.tags.length > 0 || fieldChanges.length > 0) {
                  tx.insert(schema.componentHistory)
                    .values({
                      id: `hist-${crypto.randomUUID().slice(0, 10)}`,
                      componentId,
                      kind: 'import',
                      actor: actorName,
                      tagsAddedJson: JSON.stringify(
                        Array.from(new Set(comp.tags)).sort(),
                      ),
                      tagsRemovedJson: '[]',
                      fieldChangesJson: JSON.stringify(fieldChanges),
                      createdAt: now,
                    })
                    .run()
                }
              } else {
                const tagDiff = diffTagSlugs(prev.tags, comp.tags)
                const fieldChanges = withoutMeasurements(
                  diffCustomFields(prev.customFields, comp.customFields),
                )
                if (
                  tagDiff.added.length > 0 ||
                  tagDiff.removed.length > 0 ||
                  fieldChanges.length > 0
                ) {
                  tx.insert(schema.componentHistory)
                    .values({
                      id: `hist-${crypto.randomUUID().slice(0, 10)}`,
                      componentId,
                      kind: 'import',
                      actor: actorName,
                      tagsAddedJson: JSON.stringify(tagDiff.added),
                      tagsRemovedJson: JSON.stringify(tagDiff.removed),
                      fieldChangesJson: JSON.stringify(fieldChanges),
                      createdAt: now,
                    })
                    .run()
                }
              }
            }

            // 5b. Restore or import tag schedules
            if (graph.tagSchedules !== undefined) {
              for (const sch of graph.tagSchedules) {
                const componentId = compIdBySlug.get(sch.component)
                const tagId = nodeTagIdBySlug.get(sch.tag)
                if (!componentId || !tagId) continue
                tx.insert(schema.tagSchedules)
                  .values({
                    id: `sch-${crypto.randomUUID().slice(0, 8)}`,
                    componentId,
                    tagId,
                    title: sch.title,
                    description: sch.description,
                    startsAt: sch.startsAt,
                    endsAt: sch.endsAt,
                    externalRef: sch.externalRef,
                    cancelledAt: sch.cancelledAt ?? null,
                    createdBy: actorName,
                    createdAt: now,
                    updatedAt: now,
                  })
                  .run()
              }
            } else {
              for (const sch of existingSchedules) {
                const componentId = compIdBySlug.get(sch.componentSlug!)
                const tagId = nodeTagIdBySlug.get(sch.tagSlug!)
                if (!componentId || !tagId) continue
                tx.insert(schema.tagSchedules)
                  .values({
                    id: sch.id,
                    componentId,
                    tagId,
                    title: sch.title,
                    description: sch.description,
                    startsAt: sch.startsAt,
                    endsAt: sch.endsAt,
                    externalRef: sch.externalRef,
                    cancelledAt: sch.cancelledAt,
                    createdBy: sch.createdBy,
                    createdAt: sch.createdAt,
                    updatedAt: sch.updatedAt,
                  })
                  .run()
              }
            }

            return {
              tags: graph.tags.length,
              customFields: graph.customFields.length,
              components: graph.components.length,
              dependencies: graph.dependencies.length,
              events: eventCount,
              preservedSubscriptions,
            }
          })
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to import graph JSON', cause }),
      }),

    recordComponentHistory: (params) =>
      Effect.try({
        try: () => {
          const fieldChanges = withoutMeasurements(params.fieldChanges)
          const isEmpty =
            params.tagsAdded.length + params.tagsRemoved.length + fieldChanges.length === 0
          if (isEmpty && params.kind !== 'created') return
          db.insert(schema.componentHistory)
            .values({
              id: `hist-${crypto.randomUUID().slice(0, 10)}`,
              componentId: params.componentId,
              kind: params.kind,
              actor: params.actor,
              tagsAddedJson: JSON.stringify(params.tagsAdded),
              tagsRemovedJson: JSON.stringify(params.tagsRemoved),
              fieldChangesJson: JSON.stringify(fieldChanges),
              createdAt: new Date().toISOString(),
            })
            .run()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to record component history', cause }),
      }),

    listComponentHistory: (componentId, limit = 100) =>
      Effect.try({
        try: () => {
          const clamped = Math.max(1, Math.min(MAX_CHANGES_PER_COMPONENT, Math.round(limit)))
          return db
            .select()
            .from(schema.componentHistory)
            .where(eq(schema.componentHistory.componentId, componentId))
            .orderBy(desc(schema.componentHistory.createdAt))
            .limit(clamped)
            .all()
            .map(mapHistoryRow)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list component history', cause }),
      }),

    listHistoryOfComponents: (componentIds, sinceIso) =>
      Effect.try({
        try: () => {
          const ids = [...componentIds]
          const ofComponents = inArray(schema.componentHistory.componentId, ids)
          const recordedFrom = new Map(
            db
              .select({
                id: schema.components.id,
                historyFrom: schema.components.historyFrom,
                createdAt: schema.components.createdAt,
              })
              .from(schema.components)
              .where(inArray(schema.components.id, ids))
              .all()
              .map((r) => [r.id, r.historyFrom ?? r.createdAt] as const),
          )
          const entries = db
            .select()
            .from(schema.componentHistory)
            .where(
              sinceIso === null
                ? ofComponents
                : and(ofComponents, gte(schema.componentHistory.createdAt, sinceIso)),
            )
            .orderBy(asc(schema.componentHistory.createdAt))
            .all()
            .map(mapHistoryRow)
          return { entries, recordedFrom }
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list the history of components', cause }),
      }),

    recordCheck: (check) =>
      Effect.try({
        try: () => recordCheck(db, check),
        catch: (cause) => new DbError({ message: 'Failed to record a check', cause }),
      }),

    readSeries: (params) =>
      Effect.try({
        try: () => readSeries(db, params),
        catch: (cause) => new DbError({ message: 'Failed to read measurements', cause }),
      }),

    listChecks: (params) =>
      Effect.try({
        try: () => listChecks(db, params),
        catch: (cause) => new DbError({ message: 'Failed to list checks', cause }),
      }),

    listTagSchedules: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.try({
        try: () => {
          const compIds = db
            .select({ id: schema.components.id })
            .from(schema.components)
            .where(eq(schema.components.graphId, graphId))
            .all()
            .map((r) => r.id)
          if (compIds.length === 0) return []
          return db
            .select()
            .from(schema.tagSchedules)
            .where(inArray(schema.tagSchedules.componentId, compIds))
            .orderBy(asc(schema.tagSchedules.startsAt))
            .all()
            .map(mapTagScheduleRow)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list tag schedules', cause }),
      }),

    getTagScheduleById: (id) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.tagSchedules)
            .where(eq(schema.tagSchedules.id, id))
            .get(),
        catch: (cause) =>
          new DbError({ message: 'Failed to load tag schedule', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapTagScheduleRow(row))
            : Effect.fail(new NotFoundError({ entity: 'TagSchedule', id })),
        ),
      ),

    createTagSchedule: (input, createdBy) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()
          const row = {
            id: `sch-${crypto.randomUUID().slice(0, 8)}`,
            componentId: input.componentId,
            tagId: input.tagId,
            title: input.title,
            description: input.description,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            externalRef: input.externalRef,
            cancelledAt: null,
            createdBy,
            createdAt: now,
            updatedAt: now,
          }
          db.insert(schema.tagSchedules).values(row).run()
          return mapTagScheduleRow(row)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to create tag schedule', cause }),
      }),

    updateTagSchedule: (input) =>
      Effect.try({
        try: () => {
          const existing = db
            .select()
            .from(schema.tagSchedules)
            .where(eq(schema.tagSchedules.id, input.id))
            .get()
          if (!existing) return null
          const now = new Date().toISOString()
          db.update(schema.tagSchedules)
            .set({
              tagId: input.tagId,
              title: input.title,
              description: input.description,
              startsAt: input.startsAt,
              endsAt: input.endsAt,
              externalRef: input.externalRef,
              cancelledAt:
                input.cancelledAt !== undefined
                  ? input.cancelledAt
                  : existing.cancelledAt,
              updatedAt: now,
            })
            .where(eq(schema.tagSchedules.id, input.id))
            .run()
          return db
            .select()
            .from(schema.tagSchedules)
            .where(eq(schema.tagSchedules.id, input.id))
            .get()
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to update tag schedule', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapTagScheduleRow(row))
            : Effect.fail(
                new NotFoundError({ entity: 'TagSchedule', id: input.id }),
              ),
        ),
      ),

    deleteTagSchedule: (id) =>
      Effect.try({
        try: () => {
          const existing = db
            .select({ id: schema.tagSchedules.id })
            .from(schema.tagSchedules)
            .where(eq(schema.tagSchedules.id, id))
            .get()
          if (!existing) return false
          db.delete(schema.tagSchedules)
            .where(eq(schema.tagSchedules.id, id))
            .run()
          return true
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to delete tag schedule', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'TagSchedule', id })),
        ),
      ),
  }
}

export const BlastMeshRepoLive = Layer.sync(BlastMeshRepo, () =>
  makeSqliteRepo(getDb()),
)
