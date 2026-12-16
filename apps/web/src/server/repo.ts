import crypto from 'node:crypto'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { Context, Effect, Layer } from 'effect'
import { getDb, type AppDatabase } from '@/db/client'
import * as schema from '@/db/schema'
import { ConflictError, DbError, NotFoundError } from '@/domain/errors'
import { diffCustomFields, diffTagSlugs } from '@/domain/history'
import type {
  ComponentHistoryEntry,
  ComponentHistoryKind,
  ComponentItem,
  CreateComponentInput,
  CreateCustomFieldInput,
  CreateDependencyInput,
  CreateEventInput,
  CreateTagInput,
  CustomFieldDef,
  CustomFieldsMap,
  DependencyItem,
  DowntimeEventItem,
  EventStatus,
  FieldChange,
  GraphExportV1,
  ImportGraphSummary,
  SubscriptionItem,
  TagItem,
  UpdateDependencyInput,
  UpdateTagInput,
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

export interface BlastMeshRepoShape {
  readonly listTags: () => Effect.Effect<ReadonlyArray<TagItem>, DbError>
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
  readonly listCustomFields: () => Effect.Effect<
    ReadonlyArray<CustomFieldDef>,
    DbError
  >
  readonly createCustomField: (
    input: CreateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, ConflictError | DbError>
  readonly deleteCustomField: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly listComponents: () => Effect.Effect<
    ReadonlyArray<ComponentItem>,
    DbError
  >
  readonly getComponentById: (
    id: string,
  ) => Effect.Effect<ComponentItem, NotFoundError | DbError>
  readonly createComponent: (
    input: CreateComponentInput,
  ) => Effect.Effect<ComponentItem, ConflictError | DbError>
  readonly setComponentTags: (
    componentId: string,
    tagIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>, DbError>
  readonly setComponentCustomFields: (
    componentId: string,
    customFields: CustomFieldsMap,
  ) => Effect.Effect<CustomFieldsMap, DbError>
  readonly listDependencies: () => Effect.Effect<
    ReadonlyArray<DependencyItem>,
    DbError
  >
  readonly getDependencyById: (
    id: string,
  ) => Effect.Effect<DependencyItem, NotFoundError | DbError>
  readonly createDependency: (
    input: CreateDependencyInput,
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
  readonly listEvents: () => Effect.Effect<
    ReadonlyArray<DowntimeEventItem>,
    DbError
  >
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
  readonly listSubscriptionsForUser: (
    userSub: string,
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
  ) => Effect.Effect<ImportGraphSummary, DbError>
  readonly recordComponentHistory: (params: {
    readonly componentId: string
    readonly kind: ComponentHistoryKind
    readonly actor: string
    readonly tagsAdded: ReadonlyArray<string>
    readonly tagsRemoved: ReadonlyArray<string>
    readonly fieldChanges: ReadonlyArray<FieldChange>
  }) => Effect.Effect<ComponentHistoryEntry, DbError>
  readonly listComponentHistory: (
    componentId: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DbError>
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

function mapComponentRow(
  row: typeof schema.components.$inferSelect,
  tagIds: ReadonlyArray<string>,
): ComponentItem {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    team: row.team,
    ownerGroup: row.ownerGroup,
    description: row.description,
    tier: row.tier,
    tagIds,
    customFields: parseCustomFieldsJson(row.customFieldsJson),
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
    fieldChanges: parseFieldChangesJson(row.fieldChangesJson),
    createdAt: row.createdAt,
  }
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  return err.message.includes('UNIQUE constraint failed')
}

export function makeSqliteRepo(db: AppDatabase): BlastMeshRepoShape {
  return {
    listTags: () =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.tags)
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

    listCustomFields: () =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.customFields)
            .orderBy(asc(schema.customFields.scope), asc(schema.customFields.label))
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

    listComponents: () =>
      Effect.try({
        try: () => {
          const rows = db.select().from(schema.components).all()
          const joinRows = db.select().from(schema.componentTags).all()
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
            slug: input.slug,
            name: input.name,
            team: input.team,
            ownerGroup: input.ownerGroup,
            description: input.description,
            tier: input.tier,
            customFieldsJson: JSON.stringify(input.customFields),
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

    listDependencies: () =>
      Effect.try({
        try: () => {
          const rows = db.select().from(schema.dependencies).all()
          const joinRows = db.select().from(schema.dependencyTags).all()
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

    listEvents: () =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.downtimeEvents)
            .orderBy(desc(schema.downtimeEvents.startsAt))
            .all()
            .map(mapEventRow),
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

    listSubscriptionsForUser: (userSub) =>
      Effect.try({
        try: () =>
          db
            .select()
            .from(schema.subscriptions)
            .where(eq(schema.subscriptions.userSub, userSub))
            .all()
            .map(mapSubscriptionRow),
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

    replaceGraph: (graph, actorName) =>
      Effect.try({
        try: () => {
          const now = new Date().toISOString()

          return db.transaction((tx) => {
            // Preserve existing component IDs, snapshots, history, subscriptions, and (optionally) events by slug
            const existingComponents = tx.select().from(schema.components).all()
            const existingTags = tx.select().from(schema.tags).all()
            const existingCompTags = tx.select().from(schema.componentTags).all()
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
            const oldStateBySlug = new Map(
              existingComponents.map((c) => [
                c.slug,
                {
                  tags: oldTagSlugsByCompId.get(c.id) ?? [],
                  customFields: parseCustomFieldsJson(c.customFieldsJson),
                },
              ]),
            )

            const existingHistory = tx
              .select()
              .from(schema.componentHistory)
              .all()
              .map((h) => ({
                ...h,
                componentSlug: oldIdToSlug.get(h.componentId) ?? null,
              }))
              .filter((h) => h.componentSlug !== null)

            const existingSubs = tx
              .select()
              .from(schema.subscriptions)
              .all()
              .map((s) => ({
                ...s,
                componentSlug: oldIdToSlug.get(s.componentId) ?? null,
              }))
              .filter((s) => s.componentSlug !== null)

            const existingEvents =
              graph.events === null
                ? tx
                    .select()
                    .from(schema.downtimeEvents)
                    .all()
                    .map((e) => ({
                      ...e,
                      componentSlug: oldIdToSlug.get(e.componentId) ?? null,
                    }))
                    .filter((e) => e.componentSlug !== null)
                : []

            // Clear tables in foreign-key-safe order
            tx.delete(schema.componentHistory).run()
            tx.delete(schema.dependencyTags).run()
            tx.delete(schema.componentTags).run()
            tx.delete(schema.dependencies).run()
            tx.delete(schema.downtimeEvents).run()
            tx.delete(schema.subscriptions).run()
            tx.delete(schema.components).run()
            tx.delete(schema.tags).run()
            tx.delete(schema.customFields).run()

            // 1. Insert tags
            const nodeTagIdBySlug = new Map<string, string>()
            const depTagIdBySlug = new Map<string, string>()
            for (const tag of graph.tags) {
              const id = `tag-${tag.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
              tx.insert(schema.tags)
                .values({
                  id,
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
              compIdBySlug.set(comp.slug, id)
              tx.insert(schema.components)
                .values({
                  id,
                  slug: comp.slug,
                  name: comp.name,
                  team: comp.team,
                  ownerGroup: comp.ownerGroup,
                  description: comp.description,
                  tier: comp.tier,
                  customFieldsJson: JSON.stringify(comp.customFields),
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
                const fieldChanges = diffCustomFields({}, comp.customFields)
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
                const fieldChanges = diffCustomFields(
                  prev.customFields,
                  comp.customFields,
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
          const now = new Date().toISOString()
          const row = {
            id: `hist-${crypto.randomUUID().slice(0, 10)}`,
            componentId: params.componentId,
            kind: params.kind,
            actor: params.actor,
            tagsAddedJson: JSON.stringify(params.tagsAdded),
            tagsRemovedJson: JSON.stringify(params.tagsRemoved),
            fieldChangesJson: JSON.stringify(params.fieldChanges),
            createdAt: now,
          }
          db.transaction((tx) => {
            tx.insert(schema.componentHistory).values(row).run()
            // Cap retention at 500 newest entries per component
            const overflow = tx
              .select({ id: schema.componentHistory.id })
              .from(schema.componentHistory)
              .where(eq(schema.componentHistory.componentId, params.componentId))
              .orderBy(desc(schema.componentHistory.createdAt))
              .limit(1000)
              .offset(500)
              .all()
            if (overflow.length > 0) {
              tx.delete(schema.componentHistory)
                .where(
                  inArray(
                    schema.componentHistory.id,
                    overflow.map((r) => r.id),
                  ),
                )
                .run()
            }
          })
          return mapHistoryRow(row)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to record component history', cause }),
      }),

    listComponentHistory: (componentId, limit = 100) =>
      Effect.try({
        try: () => {
          const clamped = Math.max(1, Math.min(500, Math.round(limit)))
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
  }
}

export const BlastMeshRepoLive = Layer.sync(BlastMeshRepo, () =>
  makeSqliteRepo(getDb()),
)
