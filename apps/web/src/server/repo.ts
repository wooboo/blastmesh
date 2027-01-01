import crypto from 'node:crypto'
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm'
import { Context, Effect, Layer, Schema } from 'effect'
import { getStore, type Store, type Tables, type TxDb } from '@/db/client'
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
import { listChecks, readSeries, recordCheck } from './measurements'

export interface GraphState {
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tagSchedules: ReadonlyArray<TagScheduleItem>
  readonly subscriptions: ReadonlyArray<SubscriptionItem>
}

export type ComponentTarget =
  | { readonly id: string }
  | { readonly graphId: string; readonly slug: string }

export interface ComponentHistorySpec {
  readonly kind:
    | ComponentHistoryKind
    | ((diff: {
        readonly tagsAdded: ReadonlyArray<string>
        readonly tagsRemoved: ReadonlyArray<string>
        readonly fieldChanges: ReadonlyArray<FieldChange>
      }) => ComponentHistoryKind)
  readonly actor: string
}

export interface ComponentChangeSpec<A> {
  /** Missing tags to create inside the transaction before assigning tags. */
  readonly createTags?: ReadonlyArray<CreateTagInput>
  /** Next tag IDs (defaults to keeping current tags). */
  readonly tagIds?: ReadonlyArray<string>
  /** Additional node tag slugs (resolved after `createTags`) to include in `tagIds`. */
  readonly addTagSlugs?: ReadonlyArray<string>
  /** Next custom fields map; omit to leave customFields and updatedAt untouched. */
  readonly customFields?: CustomFieldsMap
  /** History entry to record if anything changed (or when kind is 'created'). */
  readonly history?: ComponentHistorySpec
  readonly result:
    | A
    | ((after: {
        readonly component: ComponentItem
        readonly tags: ReadonlyArray<TagItem>
        readonly tagChanged: boolean
      }) => A)
}

export type ComponentChangeDecision<A, E> =
  | { readonly ok: true; readonly spec: ComponentChangeSpec<A> | null }
  | { readonly ok: false; readonly error: E }

export interface DependencyChangeSpec<A> {
  readonly tagIds?: ReadonlyArray<string>
  readonly customFields?: CustomFieldsMap
  readonly result:
    | A
    | ((after: {
        readonly dependency: DependencyItem
        readonly source: ComponentItem
        readonly target: ComponentItem
        readonly tags: ReadonlyArray<TagItem>
      }) => A)
}

export type DependencyChangeDecision<A, E> =
  | { readonly ok: true; readonly spec: DependencyChangeSpec<A> | null }
  | { readonly ok: false; readonly error: E }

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
  /** Reads all entities of one graph consistently in a single transaction. */
  readonly getGraphState: (
    graphId?: string,
    userSub?: string,
  ) => Effect.Effect<GraphState, DbError>
  readonly listTags: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<TagItem>, DbError>
  readonly getTagById: (
    id: string,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly createTag: (
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, ConflictError | DbError>
  /** Creates a tag if missing, or returns the existing one without failing on races. */
  readonly ensureTag: (
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, DbError>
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
  /** Atomically reads, decides, and saves tags, fields, and history for one component. */
  readonly changeComponent: <A, E = never>(
    target: ComponentTarget,
    change: (current: {
      readonly component: ComponentItem
      readonly tags: ReadonlyArray<TagItem>
    }) => ComponentChangeDecision<A, E>,
  ) => Effect.Effect<A | null, E | NotFoundError | DbError>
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
  /** Atomically reads, decides, and saves tags and fields for one dependency. */
  readonly changeDependency: <A, E = never>(
    id: string,
    change: (current: {
      readonly dependency: DependencyItem
      readonly source: ComponentItem
      readonly target: ComponentItem
      readonly tags: ReadonlyArray<TagItem>
    }) => DependencyChangeDecision<A, E>,
  ) => Effect.Effect<A | null, E | NotFoundError | DbError>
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
  ) => Effect.Effect<Awaited<ReturnType<typeof readSeries>>, DbError>
  readonly listChecks: (
    params: Parameters<typeof listChecks>[1],
  ) => Effect.Effect<ReadonlyArray<CheckItem>, DbError>
}

export class BlastMeshRepo extends Context.Service<
  BlastMeshRepo,
  BlastMeshRepoShape
>()('BlastMeshRepo') {}

function parseTagComputedRuleJson(raw: string | null): TagComputedRule | null {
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

function buildTagRow(input: CreateTagInput, now: string) {
  const id = `tag-${input.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
  return {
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
}

async function ensureTagTx(
  tx: TxDb,
  t: Tables,
  input: CreateTagInput,
): Promise<TagItem> {
  const graphId = input.graphId ?? schema.DEFAULT_GRAPH_ID
  const [existing] = await tx
    .select()
    .from(t.tags)
    .where(
      and(
        eq(t.tags.graphId, graphId),
        eq(t.tags.scope, input.scope),
        eq(t.tags.slug, input.slug),
      ),
    )
  if (existing) return mapTagRow(existing)

  const row = buildTagRow({ ...input, graphId }, new Date().toISOString())
  await tx.insert(t.tags).values(row).onConflictDoNothing()
  const [saved] = await tx
    .select()
    .from(t.tags)
    .where(
      and(
        eq(t.tags.graphId, graphId),
        eq(t.tags.scope, input.scope),
        eq(t.tags.slug, input.slug),
      ),
    )
  return mapTagRow(saved!)
}

async function readComponentByIdTx(
  tx: TxDb,
  t: Tables,
  id: string,
): Promise<ComponentItem | null> {
  const [row] = await tx.select().from(t.components).where(eq(t.components.id, id))
  if (!row) return null
  const joinRows = await tx
    .select({ tagId: t.componentTags.tagId })
    .from(t.componentTags)
    .where(eq(t.componentTags.componentId, id))
  return mapComponentRow(
    row,
    joinRows.map((j) => j.tagId),
  )
}

export function makeRepo(store: Store): BlastMeshRepoShape {
  const { db, t, dialect } = store

  return {
    listGraphs: () =>
      Effect.tryPromise({
        try: async () =>
          (await db.select().from(t.graphs).orderBy(asc(t.graphs.createdAt), asc(t.graphs.name)))
            .map(mapGraphRow),
        catch: (cause) =>
          new DbError({ message: 'Failed to list graphs', cause }),
      }),

    getGraphById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db.select().from(t.graphs).where(eq(t.graphs.id, id))
          return row ?? null
        },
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
      Effect.tryPromise({
        try: async () => {
          const [row] = await db.select().from(t.graphs).where(eq(t.graphs.slug, slug))
          return row ?? null
        },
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            const row = {
              id: `graph-${crypto.randomUUID().slice(0, 8)}`,
              slug: input.slug,
              name: input.name,
              description: input.description,
              layoutMode: 'dagre-lr' as const,
              createdAt: now,
              updatedAt: now,
            }
            await tx.insert(t.graphs).values(row)
            return mapGraphRow(row)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Graph with slug "${input.slug}" already exists.`,
              })
            : new DbError({ message: 'Failed to create graph', cause }),
      }),

    updateGraph: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [existing] = await tx
              .select()
              .from(t.graphs)
              .where(eq(t.graphs.id, input.id))
            if (!existing) return null
            const now = new Date().toISOString()
            const [updated] = await tx
              .update(t.graphs)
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
              .where(eq(t.graphs.id, input.id))
              .returning()
            return updated ?? null
          }),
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [existing] = await tx
              .select({ id: t.graphs.id })
              .from(t.graphs)
              .where(eq(t.graphs.id, id))
            if (!existing) return false
            await tx.delete(t.dependencies).where(eq(t.dependencies.graphId, id))
            await tx.delete(t.components).where(eq(t.components.graphId, id))
            await tx.delete(t.tags).where(eq(t.tags.graphId, id))
            await tx.delete(t.customFields).where(eq(t.customFields.graphId, id))
            await tx.delete(t.graphs).where(eq(t.graphs.id, id))
            return true
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to delete graph', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Graph', id })),
        ),
      ),

    getGraphState: (graphId = schema.DEFAULT_GRAPH_ID, userSub) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const tagRows = await tx
              .select()
              .from(t.tags)
              .where(eq(t.tags.graphId, graphId))
              .orderBy(asc(t.tags.scope), asc(t.tags.name))
            const fieldRows = await tx
              .select()
              .from(t.customFields)
              .where(eq(t.customFields.graphId, graphId))
              .orderBy(asc(t.customFields.scope), asc(t.customFields.label))
            const compRows = await tx
              .select()
              .from(t.components)
              .where(eq(t.components.graphId, graphId))
            const compIds = compRows.map((r) => r.id)
            const compTagRows =
              compIds.length > 0
                ? await tx
                    .select()
                    .from(t.componentTags)
                    .where(inArray(t.componentTags.componentId, compIds))
                : []
            const tagsByComp = new Map<string, Array<string>>()
            for (const j of compTagRows) {
              const list = tagsByComp.get(j.componentId) ?? []
              list.push(j.tagId)
              tagsByComp.set(j.componentId, list)
            }
            const depRows = await tx
              .select()
              .from(t.dependencies)
              .where(eq(t.dependencies.graphId, graphId))
            const depIds = depRows.map((r) => r.id)
            const depTagRows =
              depIds.length > 0
                ? await tx
                    .select()
                    .from(t.dependencyTags)
                    .where(inArray(t.dependencyTags.dependencyId, depIds))
                : []
            const tagsByDep = new Map<string, Array<string>>()
            for (const j of depTagRows) {
              const list = tagsByDep.get(j.dependencyId) ?? []
              list.push(j.tagId)
              tagsByDep.set(j.dependencyId, list)
            }
            const eventRows =
              compIds.length > 0
                ? await tx
                    .select()
                    .from(t.downtimeEvents)
                    .where(inArray(t.downtimeEvents.componentId, compIds))
                    .orderBy(desc(t.downtimeEvents.startsAt))
                : []
            const scheduleRows =
              compIds.length > 0
                ? await tx
                    .select()
                    .from(t.tagSchedules)
                    .where(inArray(t.tagSchedules.componentId, compIds))
                    .orderBy(asc(t.tagSchedules.startsAt))
                : []
            const subRows =
              userSub !== undefined && compIds.length > 0
                ? await tx
                    .select()
                    .from(t.subscriptions)
                    .where(
                      and(
                        eq(t.subscriptions.userSub, userSub),
                        inArray(t.subscriptions.componentId, compIds),
                      ),
                    )
                : []

            return {
              tags: tagRows.map(mapTagRow),
              customFields: fieldRows.map(mapCustomFieldRow),
              components: compRows.map((r) =>
                mapComponentRow(r, tagsByComp.get(r.id) ?? []),
              ),
              dependencies: depRows.map((r) =>
                mapDependencyRow(r, tagsByDep.get(r.id) ?? []),
              ),
              events: eventRows.map(mapEventRow),
              tagSchedules: scheduleRows.map(mapTagScheduleRow),
              subscriptions: subRows.map(mapSubscriptionRow),
            }
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to load graph state', cause }),
      }),

    listTags: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: async () =>
          (
            await db
              .select()
              .from(t.tags)
              .where(eq(t.tags.graphId, graphId))
              .orderBy(asc(t.tags.scope), asc(t.tags.name))
          ).map(mapTagRow),
        catch: (cause) => new DbError({ message: 'Failed to list tags', cause }),
      }),

    getTagById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db.select().from(t.tags).where(eq(t.tags.id, id))
          return row ?? null
        },
        catch: (cause) => new DbError({ message: 'Failed to load tag', cause }),
      }).pipe(
        Effect.flatMap((row) =>
          row
            ? Effect.succeed(mapTagRow(row))
            : Effect.fail(new NotFoundError({ entity: 'Tag', id })),
        ),
      ),

    createTag: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const row = buildTagRow(input, new Date().toISOString())
            await tx.insert(t.tags).values(row)
            return mapTagRow(row)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Tag "${input.slug}" already exists in ${input.scope} tags.`,
              })
            : new DbError({ message: 'Failed to create tag', cause }),
      }),

    ensureTag: (input) =>
      Effect.tryPromise({
        try: () => store.transaction((tx) => ensureTagTx(tx, t, input)),
        catch: (cause) =>
          new DbError({ message: 'Failed to ensure tag', cause }),
      }),

    updateTag: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            const [row] = await tx
              .update(t.tags)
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
              .where(eq(t.tags.id, input.id))
              .returning()
            return row ?? null
          }),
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const deleted = await tx
              .delete(t.tags)
              .where(eq(t.tags.id, id))
              .returning({ id: t.tags.id })
            return deleted.length > 0
          }),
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
      Effect.tryPromise({
        try: async () =>
          (
            await db
              .select()
              .from(t.customFields)
              .where(eq(t.customFields.graphId, graphId))
              .orderBy(asc(t.customFields.scope), asc(t.customFields.label))
          ).map(mapCustomFieldRow),
        catch: (cause) =>
          new DbError({ message: 'Failed to list custom fields', cause }),
      }),

    createCustomField: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            const row = {
              id: `cf-${input.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`,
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
            await tx.insert(t.customFields).values(row)
            return mapCustomFieldRow(row)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Custom field "${input.key}" already exists for ${input.scope}s.`,
              })
            : new DbError({ message: 'Failed to create custom field', cause }),
      }),

    updateCustomField: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [existing] = await tx
              .select()
              .from(t.customFields)
              .where(eq(t.customFields.id, input.id))
            if (!existing) return null
            const now = new Date().toISOString()
            const [updated] = await tx
              .update(t.customFields)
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
              .where(eq(t.customFields.id, input.id))
              .returning()
            return updated ?? null
          }),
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const deleted = await tx
              .delete(t.customFields)
              .where(eq(t.customFields.id, id))
              .returning({ id: t.customFields.id })
            return deleted.length > 0
          }),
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
      Effect.tryPromise({
        try: async () => {
          const rows = await db
            .select()
            .from(t.components)
            .where(eq(t.components.graphId, graphId))
          const compIds = rows.map((r) => r.id)
          const joinRows =
            compIds.length > 0
              ? await db
                  .select()
                  .from(t.componentTags)
                  .where(inArray(t.componentTags.componentId, compIds))
              : []
          const tagsByComp = new Map<string, Array<string>>()
          for (const j of joinRows) {
            const list = tagsByComp.get(j.componentId) ?? []
            list.push(j.tagId)
            tagsByComp.set(j.componentId, list)
          }
          return rows.map((r) => mapComponentRow(r, tagsByComp.get(r.id) ?? []))
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list components', cause }),
      }),

    getComponentById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db
            .select()
            .from(t.components)
            .where(eq(t.components.id, id))
          if (!row) return null
          const joinRows = await db
            .select({ tagId: t.componentTags.tagId })
            .from(t.componentTags)
            .where(eq(t.componentTags.componentId, id))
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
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
            await tx.insert(t.components).values(row)
            if (uniqueTags.length > 0) {
              await tx.insert(t.componentTags).values(
                uniqueTags.map((tagId) => ({
                  id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                  componentId: id,
                  tagId,
                })),
              )
            }
            return mapComponentRow(row, uniqueTags)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Component with slug "${input.slug}" already exists.`,
              })
            : new DbError({ message: 'Failed to create component', cause }),
      }),

    deleteComponent: (id) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            // Edges, tags, events, history and schedules go with it (ON DELETE CASCADE).
            await tx.delete(t.components).where(eq(t.components.id, id))
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to delete component', cause }),
      }),

    saveComponentPositions: (params) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            if (params.clearAll) {
              await tx
                .update(t.components)
                .set({ posX: null, posY: null })
                .where(eq(t.components.graphId, params.graphId))
            }
            for (const pos of params.positions) {
              await tx
                .update(t.components)
                .set({ posX: pos.x, posY: pos.y })
                .where(
                  and(
                    eq(t.components.id, pos.componentId),
                    eq(t.components.graphId, params.graphId),
                  ),
                )
            }
            if (params.layoutMode) {
              await tx
                .update(t.graphs)
                .set({ layoutMode: params.layoutMode, updatedAt: now })
                .where(eq(t.graphs.id, params.graphId))
            }
          }),
        catch: (cause) =>
          new DbError({
            message: 'Failed to save component positions',
            cause,
          }),
      }),

    changeComponent: <A, E = never>(
      target: ComponentTarget,
      change: (current: {
        readonly component: ComponentItem
        readonly tags: ReadonlyArray<TagItem>
      }) => ComponentChangeDecision<A, E>,
    ) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(
            async (
              tx,
            ): Promise<
              | { readonly kind: 'ok'; readonly value: A }
              | { readonly kind: 'noop' }
              | { readonly kind: 'not_found'; readonly id: string }
              | { readonly kind: 'error'; readonly error: E }
            > => {
              const [row] =
                'id' in target
                  ? await tx
                      .select()
                      .from(t.components)
                      .where(eq(t.components.id, target.id))
                  : await tx
                      .select()
                      .from(t.components)
                      .where(
                        and(
                          eq(t.components.graphId, target.graphId),
                          eq(t.components.slug, target.slug),
                        ),
                      )
              if (!row) {
                return {
                  kind: 'not_found',
                  id: 'id' in target ? target.id : target.slug,
                }
              }

              const joinRows = await tx
                .select({ tagId: t.componentTags.tagId })
                .from(t.componentTags)
                .where(eq(t.componentTags.componentId, row.id))
              const component = mapComponentRow(
                row,
                joinRows.map((j) => j.tagId),
              )
              const tags = (
                await tx
                  .select()
                  .from(t.tags)
                  .where(eq(t.tags.graphId, row.graphId))
                  .orderBy(asc(t.tags.scope), asc(t.tags.name))
              ).map(mapTagRow)

              const decision = change({ component, tags })
              if (!decision.ok) {
                return { kind: 'error', error: decision.error }
              }
              if (decision.spec === null) {
                return { kind: 'noop' }
              }

              const spec = decision.spec
              const allTags = [...tags]
              if (spec.createTags && spec.createTags.length > 0) {
                for (const tagInput of spec.createTags) {
                  if (
                    !allTags.some(
                      (existing) =>
                        existing.scope === tagInput.scope &&
                        existing.slug === tagInput.slug,
                    )
                  ) {
                    const created = await ensureTagTx(tx, t, {
                      ...tagInput,
                      graphId: row.graphId,
                    })
                    allTags.push(created)
                  }
                }
              }

              const rawNextTagIds =
                spec.tagIds !== undefined ? [...spec.tagIds] : [...component.tagIds]
              if (spec.addTagSlugs && spec.addTagSlugs.length > 0) {
                const nodeTagIdBySlug = new Map(
                  allTags
                    .filter((tag) => tag.scope === 'node')
                    .map((tag) => [tag.slug, tag.id]),
                )
                for (const slug of spec.addTagSlugs) {
                  const tagId = nodeTagIdBySlug.get(slug)
                  if (tagId) rawNextTagIds.push(tagId)
                }
              }

              const nextTagIds = Array.from(new Set(rawNextTagIds))
              const prevSorted = [...new Set(component.tagIds)].sort().join(',')
              const nextSorted = [...nextTagIds].sort().join(',')
              const tagChanged = prevSorted !== nextSorted

              if (tagChanged) {
                await tx
                  .delete(t.componentTags)
                  .where(eq(t.componentTags.componentId, component.id))
                if (nextTagIds.length > 0) {
                  await tx.insert(t.componentTags).values(
                    nextTagIds.map((tagId) => ({
                      id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                      componentId: component.id,
                      tagId,
                    })),
                  )
                }
              }

              let nextCustomFields = component.customFields
              let nextUpdatedAt = component.updatedAt
              if (spec.customFields !== undefined) {
                const nextJson = JSON.stringify(spec.customFields)
                if (nextJson !== row.customFieldsJson) {
                  nextUpdatedAt = new Date().toISOString()
                  await tx
                    .update(t.components)
                    .set({
                      customFieldsJson: nextJson,
                      updatedAt: nextUpdatedAt,
                    })
                    .where(eq(t.components.id, component.id))
                }
                nextCustomFields = spec.customFields
              }

              if (spec.history) {
                const tagSlugById = new Map(allTags.map((tag) => [tag.id, tag.slug]))
                const beforeSlugs = component.tagIds
                  .map((id) => tagSlugById.get(id))
                  .filter((s): s is string => Boolean(s))
                const afterSlugs = nextTagIds
                  .map((id) => tagSlugById.get(id))
                  .filter((s): s is string => Boolean(s))
                const tagDiff = diffTagSlugs(beforeSlugs, afterSlugs)
                const fieldChanges = withoutMeasurements(
                  diffCustomFields(component.customFields, nextCustomFields),
                )
                const kind =
                  typeof spec.history.kind === 'function'
                    ? spec.history.kind({
                        tagsAdded: tagDiff.added,
                        tagsRemoved: tagDiff.removed,
                        fieldChanges,
                      })
                    : spec.history.kind
                const isEmpty =
                  tagDiff.added.length +
                    tagDiff.removed.length +
                    fieldChanges.length ===
                  0
                if (!isEmpty || kind === 'created') {
                  await tx.insert(t.componentHistory).values({
                    id: `hist-${crypto.randomUUID().slice(0, 10)}`,
                    componentId: component.id,
                    kind,
                    actor: spec.history.actor,
                    tagsAddedJson: JSON.stringify(tagDiff.added),
                    tagsRemovedJson: JSON.stringify(tagDiff.removed),
                    fieldChangesJson: JSON.stringify(fieldChanges),
                    createdAt: new Date().toISOString(),
                  })
                }
              }

              const updatedComponent: ComponentItem = {
                ...component,
                tagIds: nextTagIds,
                customFields: nextCustomFields,
                updatedAt: nextUpdatedAt,
              }
              const value =
                typeof spec.result === 'function'
                  ? (
                      spec.result as (after: {
                        readonly component: ComponentItem
                        readonly tags: ReadonlyArray<TagItem>
                        readonly tagChanged: boolean
                      }) => A
                    )({
                      component: updatedComponent,
                      tags: allTags,
                      tagChanged,
                    })
                  : spec.result
              return { kind: 'ok', value }
            },
          ),
        catch: (cause) =>
          new DbError({ message: 'Failed to update component', cause }),
      }).pipe(
        Effect.flatMap((outcome): Effect.Effect<A | null, E | NotFoundError> => {
          switch (outcome.kind) {
            case 'ok':
              return Effect.succeed(outcome.value)
            case 'noop':
              return Effect.succeed(null)
            case 'not_found':
              return Effect.fail(
                new NotFoundError({ entity: 'Component', id: outcome.id }),
              )
            case 'error':
              return Effect.fail(outcome.error)
          }
        }),
      ),

    setComponentTags: (componentId, tagIds) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const uniqueTags = Array.from(new Set(tagIds))
            await tx
              .delete(t.componentTags)
              .where(eq(t.componentTags.componentId, componentId))
            if (uniqueTags.length > 0) {
              await tx.insert(t.componentTags).values(
                uniqueTags.map((tagId) => ({
                  id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                  componentId,
                  tagId,
                })),
              )
            }
            return uniqueTags
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to update component tags', cause }),
      }),

    setComponentCustomFields: (componentId, customFields) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            await tx
              .update(t.components)
              .set({
                customFieldsJson: JSON.stringify(customFields),
                updatedAt: new Date().toISOString(),
              })
              .where(eq(t.components.id, componentId))
            return customFields
          }),
        catch: (cause) =>
          new DbError({
            message: 'Failed to update component custom fields',
            cause,
          }),
      }),

    listDependencies: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: async () => {
          const rows = await db
            .select()
            .from(t.dependencies)
            .where(eq(t.dependencies.graphId, graphId))
          const depIds = rows.map((r) => r.id)
          const joinRows =
            depIds.length > 0
              ? await db
                  .select()
                  .from(t.dependencyTags)
                  .where(inArray(t.dependencyTags.dependencyId, depIds))
              : []
          const tagsByDep = new Map<string, Array<string>>()
          for (const j of joinRows) {
            const list = tagsByDep.get(j.dependencyId) ?? []
            list.push(j.tagId)
            tagsByDep.set(j.dependencyId, list)
          }
          return rows.map((r) => mapDependencyRow(r, tagsByDep.get(r.id) ?? []))
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list dependencies', cause }),
      }),

    getDependencyById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db
            .select()
            .from(t.dependencies)
            .where(eq(t.dependencies.id, id))
          if (!row) return null
          const joinRows = await db
            .select({ tagId: t.dependencyTags.tagId })
            .from(t.dependencyTags)
            .where(eq(t.dependencyTags.dependencyId, id))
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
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
            await tx.insert(t.dependencies).values(row)
            if (uniqueTags.length > 0) {
              await tx.insert(t.dependencyTags).values(
                uniqueTags.map((tagId) => ({
                  id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                  dependencyId: id,
                  tagId,
                })),
              )
            }
            return mapDependencyRow(row, uniqueTags)
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to create dependency', cause }),
      }),

    updateDependency: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [updated] = await tx
              .update(t.dependencies)
              .set({
                type: input.type,
                impactDescription: input.impactDescription,
              })
              .where(eq(t.dependencies.id, input.id))
              .returning()
            if (!updated) return null
            const joinRows = await tx
              .select({ tagId: t.dependencyTags.tagId })
              .from(t.dependencyTags)
              .where(eq(t.dependencyTags.dependencyId, input.id))
            return mapDependencyRow(
              updated,
              joinRows.map((j) => j.tagId),
            )
          }),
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const deleted = await tx
              .delete(t.dependencies)
              .where(eq(t.dependencies.id, id))
              .returning({ id: t.dependencies.id })
            return deleted.length > 0
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to delete dependency', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Dependency', id })),
        ),
      ),

    changeDependency: <A, E = never>(
      id: string,
      change: (current: {
        readonly dependency: DependencyItem
        readonly source: ComponentItem
        readonly target: ComponentItem
        readonly tags: ReadonlyArray<TagItem>
      }) => DependencyChangeDecision<A, E>,
    ) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(
            async (
              tx,
            ): Promise<
              | { readonly kind: 'ok'; readonly value: A }
              | { readonly kind: 'noop' }
              | { readonly kind: 'not_found'; readonly entity: string; readonly id: string }
              | { readonly kind: 'error'; readonly error: E }
            > => {
              const [depRow] = await tx
                .select()
                .from(t.dependencies)
                .where(eq(t.dependencies.id, id))
              if (!depRow) {
                return { kind: 'not_found', entity: 'Dependency', id }
              }
              const depTagRows = await tx
                .select({ tagId: t.dependencyTags.tagId })
                .from(t.dependencyTags)
                .where(eq(t.dependencyTags.dependencyId, id))
              const dependency = mapDependencyRow(
                depRow,
                depTagRows.map((j) => j.tagId),
              )
              const source = await readComponentByIdTx(tx, t, depRow.sourceId)
              if (!source) {
                return { kind: 'not_found', entity: 'Component', id: depRow.sourceId }
              }
              const target = await readComponentByIdTx(tx, t, depRow.targetId)
              if (!target) {
                return { kind: 'not_found', entity: 'Component', id: depRow.targetId }
              }
              const graphId = source.graphId ?? schema.DEFAULT_GRAPH_ID
              const tags = (
                await tx
                  .select()
                  .from(t.tags)
                  .where(eq(t.tags.graphId, graphId))
                  .orderBy(asc(t.tags.scope), asc(t.tags.name))
              ).map(mapTagRow)

              const decision = change({ dependency, source, target, tags })
              if (!decision.ok) {
                return { kind: 'error', error: decision.error }
              }
              if (decision.spec === null) {
                return { kind: 'noop' }
              }

              const spec = decision.spec
              const nextTagIds = Array.from(
                new Set(spec.tagIds !== undefined ? spec.tagIds : dependency.tagIds),
              )
              const prevSorted = [...new Set(dependency.tagIds)].sort().join(',')
              const nextSorted = [...nextTagIds].sort().join(',')
              if (prevSorted !== nextSorted) {
                await tx
                  .delete(t.dependencyTags)
                  .where(eq(t.dependencyTags.dependencyId, dependency.id))
                if (nextTagIds.length > 0) {
                  await tx.insert(t.dependencyTags).values(
                    nextTagIds.map((tagId) => ({
                      id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                      dependencyId: dependency.id,
                      tagId,
                    })),
                  )
                }
              }

              let nextCustomFields = dependency.customFields
              if (spec.customFields !== undefined) {
                const nextJson = JSON.stringify(spec.customFields)
                if (nextJson !== depRow.customFieldsJson) {
                  await tx
                    .update(t.dependencies)
                    .set({ customFieldsJson: nextJson })
                    .where(eq(t.dependencies.id, dependency.id))
                }
                nextCustomFields = spec.customFields
              }

              const updatedDependency: DependencyItem = {
                ...dependency,
                tagIds: nextTagIds,
                customFields: nextCustomFields,
              }
              const value =
                typeof spec.result === 'function'
                  ? (
                      spec.result as (after: {
                        readonly dependency: DependencyItem
                        readonly source: ComponentItem
                        readonly target: ComponentItem
                        readonly tags: ReadonlyArray<TagItem>
                      }) => A
                    )({
                      dependency: updatedDependency,
                      source,
                      target,
                      tags,
                    })
                  : spec.result
              return { kind: 'ok', value }
            },
          ),
        catch: (cause) =>
          new DbError({ message: 'Failed to update dependency', cause }),
      }).pipe(
        Effect.flatMap((outcome): Effect.Effect<A | null, E | NotFoundError> => {
          switch (outcome.kind) {
            case 'ok':
              return Effect.succeed(outcome.value)
            case 'noop':
              return Effect.succeed(null)
            case 'not_found':
              return Effect.fail(
                new NotFoundError({ entity: outcome.entity, id: outcome.id }),
              )
            case 'error':
              return Effect.fail(outcome.error)
          }
        }),
      ),

    setDependencyTags: (dependencyId, tagIds) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const uniqueTags = Array.from(new Set(tagIds))
            await tx
              .delete(t.dependencyTags)
              .where(eq(t.dependencyTags.dependencyId, dependencyId))
            if (uniqueTags.length > 0) {
              await tx.insert(t.dependencyTags).values(
                uniqueTags.map((tagId) => ({
                  id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                  dependencyId,
                  tagId,
                })),
              )
            }
            return uniqueTags
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to update dependency tags', cause }),
      }),

    setDependencyCustomFields: (dependencyId, customFields) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            await tx
              .update(t.dependencies)
              .set({
                customFieldsJson: JSON.stringify(customFields),
              })
              .where(eq(t.dependencies.id, dependencyId))
            return customFields
          }),
        catch: (cause) =>
          new DbError({
            message: 'Failed to update dependency custom fields',
            cause,
          }),
      }),

    listEvents: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: async () =>
          (
            await db
              .select({ event: t.downtimeEvents })
              .from(t.downtimeEvents)
              .innerJoin(t.components, eq(t.components.id, t.downtimeEvents.componentId))
              .where(eq(t.components.graphId, graphId))
              .orderBy(desc(t.downtimeEvents.startsAt))
          ).map((r) => mapEventRow(r.event)),
        catch: (cause) =>
          new DbError({ message: 'Failed to list events', cause }),
      }),

    getEventById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db
            .select()
            .from(t.downtimeEvents)
            .where(eq(t.downtimeEvents.id, id))
          return row ?? null
        },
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            const row = {
              id: `evt-${crypto.randomUUID().slice(0, 8)}`,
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
            await tx.insert(t.downtimeEvents).values(row)
            return row
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to create event', cause }),
      }),

    updateEventStatus: (eventId, status) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [row] = await tx
              .update(t.downtimeEvents)
              .set({ status })
              .where(eq(t.downtimeEvents.id, eventId))
              .returning()
            return row ?? null
          }),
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
      Effect.tryPromise({
        try: async () =>
          (
            await db
              .select({ sub: t.subscriptions })
              .from(t.subscriptions)
              .innerJoin(t.components, eq(t.components.id, t.subscriptions.componentId))
              .where(
                and(
                  eq(t.subscriptions.userSub, userSub),
                  eq(t.components.graphId, graphId),
                ),
              )
          ).map((r) => mapSubscriptionRow(r.sub)),
        catch: (cause) =>
          new DbError({ message: 'Failed to list subscriptions', cause }),
      }),

    upsertSubscription: (params) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [saved] = await tx
              .insert(t.subscriptions)
              .values({
                id: `sub-${crypto.randomUUID().slice(0, 8)}`,
                userSub: params.userSub,
                componentId: params.componentId,
                notifyPlanned: params.notifyPlanned,
                notifyUnplanned: params.notifyUnplanned,
                createdAt: new Date().toISOString(),
              })
              .onConflictDoUpdate({
                target: [t.subscriptions.userSub, t.subscriptions.componentId],
                set: {
                  notifyPlanned: params.notifyPlanned,
                  notifyUnplanned: params.notifyUnplanned,
                },
              })
              .returning()
            return mapSubscriptionRow(saved!)
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to save subscription', cause }),
      }),

    deleteSubscription: (userSub, componentId) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            await tx
              .delete(t.subscriptions)
              .where(
                and(
                  eq(t.subscriptions.userSub, userSub),
                  eq(t.subscriptions.componentId, componentId),
                ),
              )
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to delete subscription', cause }),
      }),

    replaceGraph: (graph, actorName, graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()

            // Preserve existing component IDs, positions, snapshots, history, subscriptions, and (optionally) events by slug for this graph only
            const existingComponents = await tx
              .select()
              .from(t.components)
              .where(eq(t.components.graphId, graphId))
            const existingCompIds = existingComponents.map((c) => c.id)
            const existingTags = await tx
              .select()
              .from(t.tags)
              .where(eq(t.tags.graphId, graphId))
            const existingDeps = await tx
              .select({ id: t.dependencies.id })
              .from(t.dependencies)
              .where(eq(t.dependencies.graphId, graphId))
            const existingDepIds = existingDeps.map((d) => d.id)
            const existingCompTags =
              existingCompIds.length > 0
                ? await tx
                    .select()
                    .from(t.componentTags)
                    .where(inArray(t.componentTags.componentId, existingCompIds))
                : []
            const oldTagSlugById = new Map(existingTags.map((tag) => [tag.id, tag.slug]))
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
                ? (
                    await tx
                      .select()
                      .from(t.componentHistory)
                      .where(inArray(t.componentHistory.componentId, existingCompIds))
                  )
                    .map((h) => ({
                      ...h,
                      componentSlug: oldIdToSlug.get(h.componentId) ?? null,
                    }))
                    .filter((h) => h.componentSlug !== null)
                : []

            const existingSubs =
              existingCompIds.length > 0
                ? (
                    await tx
                      .select()
                      .from(t.subscriptions)
                      .where(inArray(t.subscriptions.componentId, existingCompIds))
                  )
                    .map((s) => ({
                      ...s,
                      componentSlug: oldIdToSlug.get(s.componentId) ?? null,
                    }))
                    .filter((s) => s.componentSlug !== null)
                : []

            const existingEvents =
              graph.events === null && existingCompIds.length > 0
                ? (
                    await tx
                      .select()
                      .from(t.downtimeEvents)
                      .where(inArray(t.downtimeEvents.componentId, existingCompIds))
                  )
                    .map((e) => ({
                      ...e,
                      componentSlug: oldIdToSlug.get(e.componentId) ?? null,
                    }))
                    .filter((e) => e.componentSlug !== null)
                : []

            const existingSchedules =
              graph.tagSchedules === undefined && existingCompIds.length > 0
                ? (
                    await tx
                      .select()
                      .from(t.tagSchedules)
                      .where(inArray(t.tagSchedules.componentId, existingCompIds))
                  )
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
              await tx
                .delete(t.componentHistory)
                .where(inArray(t.componentHistory.componentId, existingCompIds))
              await tx
                .delete(t.tagSchedules)
                .where(inArray(t.tagSchedules.componentId, existingCompIds))
              await tx
                .delete(t.componentTags)
                .where(inArray(t.componentTags.componentId, existingCompIds))
              await tx
                .delete(t.downtimeEvents)
                .where(inArray(t.downtimeEvents.componentId, existingCompIds))
              await tx
                .delete(t.subscriptions)
                .where(inArray(t.subscriptions.componentId, existingCompIds))
            }
            if (existingDepIds.length > 0) {
              await tx
                .delete(t.dependencyTags)
                .where(inArray(t.dependencyTags.dependencyId, existingDepIds))
            }
            await tx.delete(t.dependencies).where(eq(t.dependencies.graphId, graphId))
            await tx.delete(t.components).where(eq(t.components.graphId, graphId))
            await tx.delete(t.tags).where(eq(t.tags.graphId, graphId))
            await tx.delete(t.customFields).where(eq(t.customFields.graphId, graphId))

            // 1. Insert tags
            const nodeTagIdBySlug = new Map<string, string>()
            const depTagIdBySlug = new Map<string, string>()
            for (const tag of graph.tags) {
              const id = `tag-${tag.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
              await tx.insert(t.tags).values({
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
              if (tag.scope === 'node') {
                nodeTagIdBySlug.set(tag.slug, id)
              } else {
                depTagIdBySlug.set(tag.slug, id)
              }
            }

            // 2. Insert custom field definitions
            for (const field of graph.customFields) {
              const id = `cf-${field.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`
              await tx.insert(t.customFields).values({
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
            }

            // 3. Insert components and component tags
            const compIdBySlug = new Map<string, string>()
            for (const comp of graph.components) {
              const id =
                oldSlugToId.get(comp.slug) ??
                `cmp-${crypto.randomUUID().slice(0, 8)}`
              const prevPos = oldPosBySlug.get(comp.slug)
              compIdBySlug.set(comp.slug, id)
              await tx.insert(t.components).values({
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

              const uniqueTagSlugs = Array.from(new Set(comp.tags))
              for (const tagSlug of uniqueTagSlugs) {
                const tagId = nodeTagIdBySlug.get(tagSlug)
                if (!tagId) continue
                await tx.insert(t.componentTags).values({
                  id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                  componentId: id,
                  tagId,
                })
              }
            }

            // 4. Insert dependencies and dependency tags
            for (const dep of graph.dependencies) {
              const sourceId = compIdBySlug.get(dep.source)
              const targetId = compIdBySlug.get(dep.target)
              if (!sourceId || !targetId) continue
              const depId = `dep-${crypto.randomUUID().slice(0, 8)}`
              await tx.insert(t.dependencies).values({
                id: depId,
                graphId,
                sourceId,
                targetId,
                type: dep.type,
                impactDescription: dep.impactDescription,
                customFieldsJson: JSON.stringify(dep.customFields),
                createdAt: now,
              })

              const uniqueTagSlugs = Array.from(new Set(dep.tags))
              for (const tagSlug of uniqueTagSlugs) {
                const tagId = depTagIdBySlug.get(tagSlug)
                if (!tagId) continue
                await tx.insert(t.dependencyTags).values({
                  id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                  dependencyId: depId,
                  tagId,
                })
              }
            }

            // 5. Insert events (imported or preserved)
            let eventCount = 0
            if (graph.events !== null) {
              for (const evt of graph.events) {
                const componentId = compIdBySlug.get(evt.component)
                if (!componentId) continue
                await tx.insert(t.downtimeEvents).values({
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
                eventCount += 1
              }
            } else {
              for (const evt of existingEvents) {
                if (!evt.componentSlug) continue
                const componentId = compIdBySlug.get(evt.componentSlug)
                if (!componentId) continue
                await tx.insert(t.downtimeEvents).values({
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
                eventCount += 1
              }
            }

            // 6. Restore user subscriptions for surviving components
            let preservedSubscriptions = 0
            for (const sub of existingSubs) {
              if (!sub.componentSlug) continue
              const componentId = compIdBySlug.get(sub.componentSlug)
              if (!componentId) continue
              await tx.insert(t.subscriptions).values({
                id: sub.id,
                userSub: sub.userSub,
                componentId,
                notifyPlanned: sub.notifyPlanned,
                notifyUnplanned: sub.notifyUnplanned,
                createdAt: sub.createdAt,
              })
              preservedSubscriptions += 1
            }

            // 7. Restore history for surviving components + log import diffs
            for (const h of existingHistory) {
              if (!h.componentSlug) continue
              const componentId = compIdBySlug.get(h.componentSlug)
              if (!componentId) continue
              await tx.insert(t.componentHistory).values({
                id: h.id,
                componentId,
                kind: h.kind,
                actor: h.actor,
                tagsAddedJson: h.tagsAddedJson,
                tagsRemovedJson: h.tagsRemovedJson,
                fieldChangesJson: h.fieldChangesJson,
                createdAt: h.createdAt,
              })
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
                  await tx.insert(t.componentHistory).values({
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
                  await tx.insert(t.componentHistory).values({
                    id: `hist-${crypto.randomUUID().slice(0, 10)}`,
                    componentId,
                    kind: 'import',
                    actor: actorName,
                    tagsAddedJson: JSON.stringify(tagDiff.added),
                    tagsRemovedJson: JSON.stringify(tagDiff.removed),
                    fieldChangesJson: JSON.stringify(fieldChanges),
                    createdAt: now,
                  })
                }
              }
            }

            // 5b. Restore or import tag schedules
            if (graph.tagSchedules !== undefined) {
              for (const sch of graph.tagSchedules) {
                const componentId = compIdBySlug.get(sch.component)
                const tagId = nodeTagIdBySlug.get(sch.tag)
                if (!componentId || !tagId) continue
                await tx.insert(t.tagSchedules).values({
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
              }
            } else {
              for (const sch of existingSchedules) {
                const componentId = compIdBySlug.get(sch.componentSlug!)
                const tagId = nodeTagIdBySlug.get(sch.tagSlug!)
                if (!componentId || !tagId) continue
                await tx.insert(t.tagSchedules).values({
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
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to import graph JSON', cause }),
      }),

    recordComponentHistory: (params) =>
      Effect.tryPromise({
        try: async () => {
          const fieldChanges = withoutMeasurements(params.fieldChanges)
          const isEmpty =
            params.tagsAdded.length + params.tagsRemoved.length + fieldChanges.length === 0
          if (isEmpty && params.kind !== 'created') return
          await store.transaction(async (tx) => {
            await tx.insert(t.componentHistory).values({
              id: `hist-${crypto.randomUUID().slice(0, 10)}`,
              componentId: params.componentId,
              kind: params.kind,
              actor: params.actor,
              tagsAddedJson: JSON.stringify(params.tagsAdded),
              tagsRemovedJson: JSON.stringify(params.tagsRemoved),
              fieldChangesJson: JSON.stringify(fieldChanges),
              createdAt: new Date().toISOString(),
            })
          })
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to record component history', cause }),
      }),

    listComponentHistory: (componentId, limit = 100) =>
      Effect.tryPromise({
        try: async () => {
          const clamped = Math.max(1, Math.min(MAX_CHANGES_PER_COMPONENT, Math.round(limit)))
          return (
            await db
              .select()
              .from(t.componentHistory)
              .where(eq(t.componentHistory.componentId, componentId))
              .orderBy(desc(t.componentHistory.createdAt))
              .limit(clamped)
          ).map(mapHistoryRow)
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list component history', cause }),
      }),

    listHistoryOfComponents: (componentIds, sinceIso) =>
      Effect.tryPromise({
        try: async () => {
          const ids = [...componentIds]
          if (ids.length === 0) {
            return { entries: [], recordedFrom: new Map<string, string>() }
          }
          return store.transaction(async (tx) => {
            const ofComponents = inArray(t.componentHistory.componentId, ids)
            const recordedFrom = new Map(
              (
                await tx
                  .select({
                    id: t.components.id,
                    historyFrom: t.components.historyFrom,
                    createdAt: t.components.createdAt,
                  })
                  .from(t.components)
                  .where(inArray(t.components.id, ids))
              ).map((r) => [r.id, r.historyFrom ?? r.createdAt] as const),
            )
            const entries = (
              await tx
                .select()
                .from(t.componentHistory)
                .where(
                  sinceIso === null
                    ? ofComponents
                    : and(ofComponents, gte(t.componentHistory.createdAt, sinceIso)),
                )
                .orderBy(asc(t.componentHistory.createdAt))
            ).map(mapHistoryRow)
            return { entries, recordedFrom }
          })
        },
        catch: (cause) =>
          new DbError({ message: 'Failed to list the history of components', cause }),
      }),

    recordCheck: (check) =>
      Effect.tryPromise({
        try: () => recordCheck(store, check),
        catch: (cause) => new DbError({ message: 'Failed to record a check', cause }),
      }),

    readSeries: (params) =>
      Effect.tryPromise({
        try: () => readSeries(store, params),
        catch: (cause) => new DbError({ message: 'Failed to read measurements', cause }),
      }),

    listChecks: (params) =>
      Effect.tryPromise({
        try: () => listChecks(store, params),
        catch: (cause) => new DbError({ message: 'Failed to list checks', cause }),
      }),

    listTagSchedules: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: async () =>
          (
            await db
              .select({ schedule: t.tagSchedules })
              .from(t.tagSchedules)
              .innerJoin(t.components, eq(t.components.id, t.tagSchedules.componentId))
              .where(eq(t.components.graphId, graphId))
              .orderBy(asc(t.tagSchedules.startsAt))
          ).map((r) => mapTagScheduleRow(r.schedule)),
        catch: (cause) =>
          new DbError({ message: 'Failed to list tag schedules', cause }),
      }),

    getTagScheduleById: (id) =>
      Effect.tryPromise({
        try: async () => {
          const [row] = await db
            .select()
            .from(t.tagSchedules)
            .where(eq(t.tagSchedules.id, id))
          return row ?? null
        },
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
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
            await tx.insert(t.tagSchedules).values(row)
            return mapTagScheduleRow(row)
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to create tag schedule', cause }),
      }),

    updateTagSchedule: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const [existing] = await tx
              .select()
              .from(t.tagSchedules)
              .where(eq(t.tagSchedules.id, input.id))
            if (!existing) return null
            const now = new Date().toISOString()
            const [updated] = await tx
              .update(t.tagSchedules)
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
              .where(eq(t.tagSchedules.id, input.id))
              .returning()
            return updated ?? null
          }),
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
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const deleted = await tx
              .delete(t.tagSchedules)
              .where(eq(t.tagSchedules.id, id))
              .returning({ id: t.tagSchedules.id })
            return deleted.length > 0
          }),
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

export const BlastMeshRepoLive = Layer.effect(
  BlastMeshRepo,
  Effect.tryPromise({
    try: () => getStore(),
    catch: (cause) => new DbError({ message: 'Failed to open database', cause }),
  }).pipe(Effect.map(makeRepo)),
)
