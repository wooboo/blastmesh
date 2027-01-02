import crypto from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { Context, Effect, Layer, Schema } from 'effect'
import { getStore, type ReadDb, type Store, type Tables, type TxDb } from '@/db/client'
import * as schema from '@/db/schema'
import { defaultAlertLevel } from '@/domain/alert-tags'
import {
  ConflictError,
  DbError,
  isDomainError,
  NotFoundError,
  ValidationError,
  type DomainError,
} from '@/domain/errors'
import {
  diffCustomFields,
  diffTagSlugs,
  MAX_CHANGES_PER_COMPONENT,
  withoutMeasurements,
} from '@/domain/history'
import type {
  CheckItem,
  SeriesPoint,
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
import {
  flushFullQueue,
  listChecksTx,
  queueCheck,
  readSeriesTx,
  withAllChecks,
  type CheckToQueue,
} from './measurements'

export interface SelectedGraph {
  readonly graph: GraphItem
  readonly graphs: ReadonlyArray<GraphItem>
}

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

export interface ComponentEdit {
  /** Missing tags to create inside the transaction and assign to the component. */
  readonly newTags?: ReadonlyArray<CreateTagInput>
  /** Next tag IDs (defaults to keeping current tags); `newTags` are added on top. */
  readonly tagIds?: ReadonlyArray<string>
  /** Next custom fields map; omit to leave customFields and updatedAt untouched. */
  readonly customFields?: CustomFieldsMap
  /** When set, records a history entry if anything changed. */
  readonly history?: {
    readonly actor: string
    /** Uses 'probe' when true; otherwise 'tags' if tags changed, else 'fields'. */
    readonly probe?: boolean
  }
  /** The check that reported this, kept whether or not it changed anything. */
  readonly check?: Omit<CheckToQueue, 'componentId'>
}

export interface ComponentChangeResult<E extends ComponentEdit = ComponentEdit> {
  readonly component: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
  readonly tagChanged: boolean
  readonly edit: E
}

export interface ComponentChangeWithGraphResult<E extends ComponentEdit = ComponentEdit>
  extends ComponentChangeResult<E> {
  readonly graphState: GraphState
}

export interface DependencyEdit {
  readonly tagIds?: ReadonlyArray<string>
  readonly customFields?: CustomFieldsMap
}

export interface DependencyChangeResult<E extends DependencyEdit = DependencyEdit> {
  readonly dependency: DependencyItem
  readonly source: ComponentItem
  readonly target: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
  readonly edit: E
}

export interface DependencyChangeWithGraphResult<E extends DependencyEdit = DependencyEdit>
  extends DependencyChangeResult<E> {
  readonly graphState: GraphState
}

/** What a change decides from, read inside its transaction. */
export interface CurrentComponent {
  readonly component: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
}

export interface CurrentDependency {
  readonly dependency: DependencyItem
  readonly source: ComponentItem
  readonly target: ComponentItem
  readonly tags: ReadonlyArray<TagItem>
}

export interface ChangeComponentFn {
  <E extends ComponentEdit>(
    target: ComponentTarget,
    change: (current: CurrentComponent) => E,
    options: { readonly includeGraph: true },
  ): Effect.Effect<ComponentChangeWithGraphResult<E>, DomainError>
  <E extends ComponentEdit>(
    target: ComponentTarget,
    change: (current: CurrentComponent) => E,
  ): Effect.Effect<ComponentChangeResult<E>, DomainError>
  <E extends ComponentEdit>(
    target: ComponentTarget,
    change: (current: CurrentComponent) => E | null,
  ): Effect.Effect<ComponentChangeResult<E> | null, DomainError>
}

export interface ChangeDependencyFn {
  <E extends DependencyEdit>(
    id: string,
    change: (current: CurrentDependency) => E,
    options: { readonly includeGraph: true },
  ): Effect.Effect<DependencyChangeWithGraphResult<E>, DomainError>
  <E extends DependencyEdit>(
    id: string,
    change: (current: CurrentDependency) => E,
  ): Effect.Effect<DependencyChangeResult<E>, DomainError>
  <E extends DependencyEdit>(
    id: string,
    change: (current: CurrentDependency) => E | null,
  ): Effect.Effect<DependencyChangeResult<E> | null, DomainError>
}

/** Without a start: since the oldest record. Without an end: until now. */
export interface PeriodInput {
  readonly startMs: number | null
  readonly endMs: number | null
}

/** The period that was read, and when. */
export interface ReadPeriod {
  readonly nowMs: number
  readonly startMs: number
  readonly endMs: number
}

type SeriesOfComponents = Awaited<ReturnType<typeof readSeriesTx>>

export interface BlastMeshRepoShape {
  readonly listGraphs: () => Effect.Effect<ReadonlyArray<GraphItem>, DbError>
  readonly createGraph: (
    input: CreateGraphInput,
  ) => Effect.Effect<GraphItem, ConflictError | DbError>
  readonly updateGraph: (
    input: UpdateGraphInput,
  ) => Effect.Effect<GraphItem, NotFoundError | DbError>
  readonly deleteGraph: (
    id: string,
  ) => Effect.Effect<void, ValidationError | NotFoundError | DbError>
  /** The graph that `pickGraph` finds with all its entities, from the same moment. */
  readonly getGraphState: (
    graph?: string,
    userSub?: string,
  ) => Effect.Effect<GraphState & SelectedGraph, NotFoundError | DbError>
  readonly listTags: (
    graphId?: string,
  ) => Effect.Effect<ReadonlyArray<TagItem>, DbError>
  readonly getTagById: (
    id: string,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly createTag: (
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, ConflictError | NotFoundError | DbError>
  /** Creates a tag if missing, or returns the existing one without failing on races. */
  readonly ensureTag: (
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly updateTag: (
    input: UpdateTagInput,
  ) => Effect.Effect<TagItem, NotFoundError | DbError>
  readonly deleteTag: (id: string) => Effect.Effect<void, NotFoundError | DbError>
  readonly createCustomField: (
    input: CreateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, ConflictError | NotFoundError | DbError>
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
  /** Also records that and by whom it was created. */
  readonly createComponent: (
    input: CreateComponentInput,
    actor: string,
  ) => Effect.Effect<ComponentItem, ConflictError | NotFoundError | DbError>
  readonly deleteComponent: (
    graphId: string,
    slug: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly saveComponentPositions: (params: {
    readonly graphId: string
    readonly positions: ReadonlyArray<ComponentPositionEntry>
    readonly clearAll?: boolean
    readonly layoutMode?: GraphLayoutMode
  }) => Effect.Effect<void, DbError>
  /** Atomically reads, decides, and saves tags, fields, and history for one component. */
  readonly changeComponent: ChangeComponentFn
  readonly getDependencyById: (
    id: string,
  ) => Effect.Effect<DependencyItem, NotFoundError | DbError>
  readonly createDependency: (
    input: CreateDependencyInput & {
      readonly graphId?: string
      readonly rejectDuplicateMessage?: string
    },
  ) => Effect.Effect<DependencyItem, ConflictError | DbError>
  readonly updateDependency: (
    input: UpdateDependencyInput,
  ) => Effect.Effect<DependencyItem, NotFoundError | DbError>
  readonly deleteDependency: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  /** Atomically reads, decides, and saves tags and fields for one dependency. */
  readonly changeDependency: ChangeDependencyFn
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
  ) => Effect.Effect<ImportGraphSummary, NotFoundError | DbError>
  /** The latest entries of one component, newest first. */
  readonly listComponentHistory: (
    target: { readonly id: string } | { readonly graph: string | undefined; readonly slug: string },
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, NotFoundError | DbError>
  /**
   * The components of the graph that `pickGraph` finds, with their history and the measurements
   * of these keys, all from the same moment. Entries are oldest first and reach up to now.
   */
  readonly getGraphHistory: (params: {
    readonly graph: string
    readonly period: PeriodInput
    readonly keys: ReadonlyArray<string>
  }) => Effect.Effect<
    ReadPeriod & {
      readonly components: ReadonlyArray<ComponentItem>
      readonly tags: ReadonlyArray<TagItem>
      readonly entries: ReadonlyArray<ComponentHistoryEntry>
      /** Since when the entries of each component are complete. */
      readonly recordedFrom: ReadonlyMap<string, string>
      readonly series: SeriesOfComponents
    },
    NotFoundError | DbError
  >
  /** The same for one component, with all its measurements and its latest checks. */
  readonly getNodeHistory: (params: {
    readonly componentId: string
    readonly period: PeriodInput
    readonly checksLimit: number
  }) => Effect.Effect<
    ReadPeriod & {
      readonly entries: ReadonlyArray<ComponentHistoryEntry>
      readonly recordedFrom: string
      readonly series: Readonly<Record<string, ReadonlyArray<SeriesPoint>>>
      readonly checks: ReadonlyArray<CheckItem>
    },
    NotFoundError | DbError
  >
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

function mapTagRow(row: Tables['tags']['$inferSelect']): TagItem {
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
  row: Tables['tagSchedules']['$inferSelect'],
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
  row: Tables['customFields']['$inferSelect'],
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

function mapGraphRow(row: Tables['graphs']['$inferSelect']): GraphItem {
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
  row: Tables['components']['$inferSelect'],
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
  row: Tables['dependencies']['$inferSelect'],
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
  row: Tables['downtimeEvents']['$inferSelect'],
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
  row: Tables['subscriptions']['$inferSelect'],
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
  row: Tables['componentHistory']['$inferSelect'],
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
  const [created] = await tx
    .insert(t.tags)
    .values(buildTagRow({ ...input, graphId }, new Date().toISOString()))
    .onConflictDoNothing()
    .returning()
  if (created) return mapTagRow(created)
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
  return mapTagRow(existing!)
}

/** Records what changed. Measurements do not count; `queueCheck` keeps those. */
async function recordHistoryTx(
  tx: TxDb,
  t: Tables,
  change: {
    readonly componentId: string
    /** Without one: `tags` if tags changed, else `fields`. */
    readonly kind?: ComponentHistoryKind
    readonly actor: string
    readonly tags: ReadonlyArray<TagItem>
    readonly before: Pick<ComponentItem, 'tagIds' | 'customFields'>
    readonly after: Pick<ComponentItem, 'tagIds' | 'customFields'>
  },
): Promise<void> {
  const slugById = new Map(change.tags.map((tag) => [tag.id, tag.slug]))
  const slugsOf = (ids: ReadonlyArray<string>) =>
    ids.map((id) => slugById.get(id)).filter((s): s is string => Boolean(s))
  const { added, removed } = diffTagSlugs(
    slugsOf(change.before.tagIds),
    slugsOf(change.after.tagIds),
  )
  const fieldChanges = withoutMeasurements(
    diffCustomFields(change.before.customFields, change.after.customFields),
  )
  const tagChanges = added.length + removed.length
  if (tagChanges + fieldChanges.length === 0 && change.kind !== 'created') return
  await tx.insert(t.componentHistory).values({
    id: `hist-${crypto.randomUUID().slice(0, 10)}`,
    componentId: change.componentId,
    kind: change.kind ?? (tagChanges > 0 ? 'tags' : 'fields'),
    actor: change.actor,
    tagsAddedJson: JSON.stringify(added),
    tagsRemovedJson: JSON.stringify(removed),
    fieldChangesJson: JSON.stringify(fieldChanges),
    createdAt: new Date().toISOString(),
  })
}

async function readHistory(
  db: ReadDb,
  t: Tables,
  componentIds: ReadonlyArray<string>,
  input: PeriodInput,
) {
  const ids = [...componentIds]
  const rows = await db
    .select({
      id: t.components.id,
      historyFrom: t.components.historyFrom,
      createdAt: t.components.createdAt,
    })
    .from(t.components)
    .where(inArray(t.components.id, ids))
  const ofComponents = inArray(t.componentHistory.componentId, ids)
  const entries = await db
    .select()
    .from(t.componentHistory)
    .where(
      input.startMs === null
        ? ofComponents
        : and(
            ofComponents,
            gte(t.componentHistory.createdAt, new Date(input.startMs).toISOString()),
          ),
    )
    .orderBy(asc(t.componentHistory.createdAt))
  const recordedFrom = new Map(rows.map((r) => [r.id, r.historyFrom ?? r.createdAt]))
  const nowMs = Date.now()
  const startMs =
    input.startMs ??
    [...recordedFrom.values()]
      .map((iso) => Date.parse(iso))
      .reduce((a, b) => Math.min(a, b), nowMs - 60_000)
  const period: ReadPeriod = {
    nowMs,
    startMs,
    endMs: Math.max(startMs + 1_000, input.endMs ?? nowMs),
  }
  return { entries: entries.map(mapHistoryRow), recordedFrom, period }
}

/** Tag ids by the component or dependency they belong to. */
function groupTagIds<J extends { readonly tagId: string }>(
  joinRows: ReadonlyArray<J>,
  ownerOf: (row: J) => string,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const byOwner = new Map<string, Array<string>>()
  for (const row of joinRows) {
    const list = byOwner.get(ownerOf(row))
    if (list) list.push(row.tagId)
    else byOwner.set(ownerOf(row), [row.tagId])
  }
  return byOwner
}

async function readTags(db: ReadDb, t: Tables, graphId: string): Promise<ReadonlyArray<TagItem>> {
  const rows = await db
    .select()
    .from(t.tags)
    .where(eq(t.tags.graphId, graphId))
    .orderBy(asc(t.tags.scope), asc(t.tags.name), asc(t.tags.slug))
  return rows.map(mapTagRow)
}

// The readers of components and dependencies need two queries, so only inside a transaction do an
// item and its tags come from the same moment. They name their order, because PostgreSQL returns a
// row in another place after each update, and the automatic layout of the map follows the order.
// Dependencies come in the order they were added: an import gives all of them the same time.
// SQLite numbers its rows in `rowid`, and the first PostgreSQL migration adds a column like it.
async function readComponents(
  db: ReadDb,
  t: Tables,
  graphId: string,
): Promise<ReadonlyArray<ComponentItem>> {
  const rows = await db
    .select()
    .from(t.components)
    .where(eq(t.components.graphId, graphId))
    .orderBy(asc(t.components.slug))
  if (rows.length === 0) return []
  const joinRows = await db
    .select()
    .from(t.componentTags)
    .where(inArray(t.componentTags.componentId, rows.map((r) => r.id)))
    .orderBy(asc(t.componentTags.tagId))
  const tagsByComp = groupTagIds(joinRows, (j) => j.componentId)
  return rows.map((r) => mapComponentRow(r, tagsByComp.get(r.id) ?? []))
}

async function readDependencies(
  db: ReadDb,
  t: Tables,
  graphId: string,
): Promise<ReadonlyArray<DependencyItem>> {
  const rows = await db
    .select()
    .from(t.dependencies)
    .where(eq(t.dependencies.graphId, graphId))
    .orderBy(sql`rowid`)
  if (rows.length === 0) return []
  const joinRows = await db
    .select()
    .from(t.dependencyTags)
    .where(inArray(t.dependencyTags.dependencyId, rows.map((r) => r.id)))
    .orderBy(asc(t.dependencyTags.tagId))
  const tagsByDep = groupTagIds(joinRows, (j) => j.dependencyId)
  return rows.map((r) => mapDependencyRow(r, tagsByDep.get(r.id) ?? []))
}

async function readComponentById(
  db: ReadDb,
  t: Tables,
  id: string,
): Promise<ComponentItem | null> {
  const [row] = await db.select().from(t.components).where(eq(t.components.id, id))
  if (!row) return null
  const joinRows = await db
    .select({ tagId: t.componentTags.tagId })
    .from(t.componentTags)
    .where(eq(t.componentTags.componentId, id))
    .orderBy(asc(t.componentTags.tagId))
  return mapComponentRow(
    row,
    joinRows.map((j) => j.tagId),
  )
}

async function readGraphs(db: ReadDb, t: Tables): Promise<ReadonlyArray<GraphItem>> {
  const rows = await db.select().from(t.graphs).orderBy(asc(t.graphs.createdAt), asc(t.graphs.name))
  return rows.map(mapGraphRow)
}

/** The graph with this slug or id, or the default one when none is given; or else the oldest. */
export function pickGraph(graphs: ReadonlyArray<GraphItem>, slugOrId?: string): SelectedGraph {
  const wanted = slugOrId?.trim().toLowerCase()
  const graph =
    (wanted
      ? graphs.find((g) => g.slug === wanted || g.id === wanted)
      : graphs.find((g) => g.slug === schema.DEFAULT_GRAPH_SLUG)) ?? graphs[0]
  if (!graph) {
    throw new NotFoundError({ entity: 'Graph', id: wanted ?? schema.DEFAULT_GRAPH_SLUG })
  }
  return { graph, graphs }
}

/**
 * The SQLite migrations never created the foreign keys to `graphs` that the schema declares, so
 * rows written into a deleted graph would stay there unseen.
 */
async function requireGraphTx(tx: TxDb, t: Tables, graphId: string): Promise<void> {
  const [graph] = await tx
    .select({ id: t.graphs.id })
    .from(t.graphs)
    .where(eq(t.graphs.id, graphId))
  if (!graph) throw new NotFoundError({ entity: 'Graph', id: graphId })
}

const notFoundOr = (message: string) => (cause: unknown) =>
  cause instanceof NotFoundError ? cause : new DbError({ message, cause })

async function readGraphState(
  db: ReadDb,
  t: Tables,
  graphId: string,
  userSub?: string,
): Promise<GraphState> {
  const tags = await readTags(db, t, graphId)
  const fieldRows = await db
    .select()
    .from(t.customFields)
    .where(eq(t.customFields.graphId, graphId))
    .orderBy(asc(t.customFields.scope), asc(t.customFields.label), asc(t.customFields.key))
  const components = await readComponents(db, t, graphId)
  const dependencies = await readDependencies(db, t, graphId)
  const compIds = components.map((c) => c.id)
  const eventRows =
    compIds.length > 0
      ? await db
          .select()
          .from(t.downtimeEvents)
          .where(inArray(t.downtimeEvents.componentId, compIds))
          .orderBy(desc(t.downtimeEvents.startsAt), asc(t.downtimeEvents.id))
      : []
  const scheduleRows =
    compIds.length > 0
      ? await db
          .select()
          .from(t.tagSchedules)
          .where(inArray(t.tagSchedules.componentId, compIds))
          .orderBy(asc(t.tagSchedules.startsAt), asc(t.tagSchedules.id))
      : []
  const subRows =
    userSub !== undefined && compIds.length > 0
      ? await db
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
    tags,
    customFields: fieldRows.map(mapCustomFieldRow),
    components,
    dependencies,
    events: eventRows.map(mapEventRow),
    tagSchedules: scheduleRows.map(mapTagScheduleRow),
    subscriptions: subRows.map(mapSubscriptionRow),
  }
}

export function makeRepo(store: Store): BlastMeshRepoShape {
  const { db, t, dialect } = store

  const changeComponentImpl = (
    target: ComponentTarget,
    change: (current: CurrentComponent) => ComponentEdit | null,
    options?: { readonly includeGraph?: boolean },
  ) =>
    Effect.tryPromise({
      try: async () => {
        const result = await store.transaction(async (tx) => {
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
            throw new NotFoundError({
              entity: 'Component',
              id: 'id' in target ? target.id : target.slug,
            })
          }

          const joinRows = await tx
            .select({ tagId: t.componentTags.tagId })
            .from(t.componentTags)
            .where(eq(t.componentTags.componentId, row.id))
            .orderBy(asc(t.componentTags.tagId))
          const component = mapComponentRow(
            row,
            joinRows.map((j) => j.tagId),
          )
          const tags = await readTags(tx, t, row.graphId)

          const edit = change({ component, tags })
          if (edit === null) return null

          const allTags = [...tags]
          const rawNextTagIds =
            edit.tagIds !== undefined ? [...edit.tagIds] : [...component.tagIds]

          if (edit.newTags && edit.newTags.length > 0) {
            for (const tagInput of edit.newTags) {
              let resolved = allTags.find(
                (existing) =>
                  existing.scope === tagInput.scope &&
                  existing.slug === tagInput.slug,
              )
              if (!resolved) {
                resolved = await ensureTagTx(tx, t, {
                  ...tagInput,
                  graphId: row.graphId,
                })
                allTags.push(resolved)
              }
              rawNextTagIds.push(resolved.id)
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
          if (edit.customFields !== undefined) {
            const nextJson = JSON.stringify(edit.customFields)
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
            nextCustomFields = edit.customFields
          }

          const updatedComponent: ComponentItem = {
            ...component,
            tagIds: nextTagIds,
            customFields: nextCustomFields,
            updatedAt: nextUpdatedAt,
          }
          if (edit.history) {
            await recordHistoryTx(tx, t, {
              componentId: component.id,
              ...(edit.history.probe ? { kind: 'probe' as const } : {}),
              actor: edit.history.actor,
              tags: allTags,
              before: component,
              after: updatedComponent,
            })
          }
          const base: ComponentChangeResult = {
            component: updatedComponent,
            tags: allTags,
            tagChanged,
            edit,
          }
          const answer = options?.includeGraph
            ? { ...base, graphState: await readGraphState(tx, t, row.graphId) }
            : base
          // Last, when only the commit can still fail, but inside the transaction, so that no
          // reader sees the change without its check.
          if (edit.check) queueCheck({ componentId: component.id, ...edit.check })
          return answer
        })
        if (result?.edit.check) await flushFullQueue(store)
        return result
      },
      catch: (cause): DomainError =>
        isDomainError(cause)
          ? cause
          : new DbError({ message: 'Failed to update component', cause }),
    })

  const changeDependencyImpl = (
    id: string,
    change: (current: CurrentDependency) => DependencyEdit | null,
    options?: { readonly includeGraph?: boolean },
  ) =>
    Effect.tryPromise({
      try: () =>
        store.transaction(async (tx) => {
          const [depRow] = await tx
            .select()
            .from(t.dependencies)
            .where(eq(t.dependencies.id, id))
          if (!depRow) {
            throw new NotFoundError({ entity: 'Dependency', id })
          }
          const depTagRows = await tx
            .select({ tagId: t.dependencyTags.tagId })
            .from(t.dependencyTags)
            .where(eq(t.dependencyTags.dependencyId, id))
            .orderBy(asc(t.dependencyTags.tagId))
          const dependency = mapDependencyRow(
            depRow,
            depTagRows.map((j) => j.tagId),
          )
          const source = await readComponentById(tx, t, depRow.sourceId)
          if (!source) {
            throw new NotFoundError({ entity: 'Component', id: depRow.sourceId })
          }
          const target = await readComponentById(tx, t, depRow.targetId)
          if (!target) {
            throw new NotFoundError({ entity: 'Component', id: depRow.targetId })
          }
          const graphId = source.graphId ?? schema.DEFAULT_GRAPH_ID
          const tags = await readTags(tx, t, graphId)

          const edit = change({ dependency, source, target, tags })
          if (edit === null) return null

          const nextTagIds = Array.from(
            new Set(edit.tagIds !== undefined ? edit.tagIds : dependency.tagIds),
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
          if (edit.customFields !== undefined) {
            const nextJson = JSON.stringify(edit.customFields)
            if (nextJson !== depRow.customFieldsJson) {
              await tx
                .update(t.dependencies)
                .set({ customFieldsJson: nextJson })
                .where(eq(t.dependencies.id, dependency.id))
            }
            nextCustomFields = edit.customFields
          }

          const updatedDependency: DependencyItem = {
            ...dependency,
            tagIds: nextTagIds,
            customFields: nextCustomFields,
          }
          const base: DependencyChangeResult = {
            dependency: updatedDependency,
            source,
            target,
            tags,
            edit,
          }
          if (options?.includeGraph) {
            return {
              ...base,
              graphState: await readGraphState(tx, t, graphId),
            }
          }
          return base
        }),
      catch: (cause): DomainError =>
        isDomainError(cause)
          ? cause
          : new DbError({ message: 'Failed to update dependency', cause }),
    })

  return {
    listGraphs: () =>
      Effect.tryPromise({
        try: () => readGraphs(db, t),
        catch: (cause) =>
          new DbError({ message: 'Failed to list graphs', cause }),
      }),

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
            const all = await tx.select({ id: t.graphs.id }).from(t.graphs)
            if (all.length <= 1) {
              throw new ValidationError({
                message: 'Cannot delete the last remaining graph.',
              })
            }
            if (!all.some((g) => g.id === id)) {
              throw new NotFoundError({ entity: 'Graph', id })
            }
            await tx.delete(t.dependencies).where(eq(t.dependencies.graphId, id))
            await tx.delete(t.components).where(eq(t.components.graphId, id))
            await tx.delete(t.tags).where(eq(t.tags.graphId, id))
            await tx.delete(t.customFields).where(eq(t.customFields.graphId, id))
            await tx.delete(t.graphs).where(eq(t.graphs.id, id))
          }),
        catch: (cause) =>
          cause instanceof ValidationError || cause instanceof NotFoundError
            ? cause
            : new DbError({ message: 'Failed to delete graph', cause }),
      }),

    getGraphState: (slugOrId, userSub) =>
      Effect.tryPromise({
        try: () =>
          store.snapshot(async (tx) => {
            const selected = pickGraph(await readGraphs(tx, t), slugOrId)
            return { ...selected, ...(await readGraphState(tx, t, selected.graph.id, userSub)) }
          }),
        catch: notFoundOr('Failed to load graph state'),
      }),

    listTags: (graphId = schema.DEFAULT_GRAPH_ID) =>
      Effect.tryPromise({
        try: () => readTags(db, t, graphId),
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
            await requireGraphTx(tx, t, row.graphId)
            await tx.insert(t.tags).values(row)
            return mapTagRow(row)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Tag "${input.slug}" already exists in ${input.scope} tags.`,
              })
            : notFoundOr('Failed to create tag')(cause),
      }),

    ensureTag: (input) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            await requireGraphTx(tx, t, input.graphId ?? schema.DEFAULT_GRAPH_ID)
            return ensureTagTx(tx, t, input)
          }),
        catch: notFoundOr('Failed to ensure tag'),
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
            await requireGraphTx(tx, t, row.graphId)
            await tx.insert(t.customFields).values(row)
            return mapCustomFieldRow(row)
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Custom field "${input.key}" already exists for ${input.scope}s.`,
              })
            : notFoundOr('Failed to create custom field')(cause),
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
        try: () => readComponents(db, t, graphId),
        catch: (cause) => new DbError({ message: 'Failed to list components', cause }),
      }),

    getComponentById: (id) =>
      Effect.tryPromise({
        try: () => readComponentById(db, t, id),
        catch: (cause) =>
          new DbError({ message: 'Failed to load component', cause }),
      }).pipe(
        Effect.flatMap((item) =>
          item
            ? Effect.succeed(item)
            : Effect.fail(new NotFoundError({ entity: 'Component', id })),
        ),
      ),

    createComponent: (input, actor) =>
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
            await requireGraphTx(tx, t, row.graphId)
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
            const created = mapComponentRow(row, uniqueTags)
            await recordHistoryTx(tx, t, {
              componentId: id,
              kind: 'created',
              actor,
              tags: await readTags(tx, t, row.graphId),
              before: { tagIds: [], customFields: {} },
              after: created,
            })
            return created
          }),
        catch: (cause) =>
          dialect.isUniqueViolation(cause)
            ? new ConflictError({
                message: `Component with slug "${input.slug}" already exists.`,
              })
            : notFoundOr('Failed to create component')(cause),
      }),

    deleteComponent: (graphId, slug) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            // Edges, tags, events, history and schedules go with it (ON DELETE CASCADE).
            const deleted = await tx
              .delete(t.components)
              .where(and(eq(t.components.graphId, graphId), eq(t.components.slug, slug)))
              .returning({ id: t.components.id })
            return deleted.length > 0
          }),
        catch: (cause) =>
          new DbError({ message: 'Failed to delete component', cause }),
      }).pipe(
        Effect.flatMap((deleted) =>
          deleted
            ? Effect.void
            : Effect.fail(new NotFoundError({ entity: 'Component', id: slug })),
        ),
      ),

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

    changeComponent: changeComponentImpl as ChangeComponentFn,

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
            .orderBy(asc(t.dependencyTags.tagId))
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
            const graphId = input.graphId ?? schema.DEFAULT_GRAPH_ID
            if (input.rejectDuplicateMessage) {
              const [existing] = await tx
                .select({ id: t.dependencies.id })
                .from(t.dependencies)
                .where(
                  and(
                    eq(t.dependencies.graphId, graphId),
                    eq(t.dependencies.sourceId, input.sourceId),
                    eq(t.dependencies.targetId, input.targetId),
                  ),
                )
                .limit(1)
              if (existing) {
                throw new ConflictError({ message: input.rejectDuplicateMessage })
              }
            }
            const now = new Date().toISOString()
            const id = `dep-${crypto.randomUUID().slice(0, 8)}`
            const row = {
              id,
              graphId,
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
          cause instanceof ConflictError
            ? cause
            : new DbError({ message: 'Failed to create dependency', cause }),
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
              .orderBy(asc(t.dependencyTags.tagId))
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

    changeDependency: changeDependencyImpl as ChangeDependencyFn,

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
            await requireGraphTx(tx, t, graphId)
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
        catch: notFoundOr('Failed to import graph JSON'),
      }),

    listComponentHistory: (target, limit = 100) =>
      Effect.tryPromise({
        try: () =>
          store.snapshot(async (tx) => {
            const wanted =
              'id' in target
                ? eq(t.components.id, target.id)
                : and(
                    eq(
                      t.components.graphId,
                      pickGraph(await readGraphs(tx, t), target.graph).graph.id,
                    ),
                    eq(t.components.slug, target.slug),
                  )
            const [component] = await tx
              .select({ id: t.components.id })
              .from(t.components)
              .where(wanted)
            if (!component) {
              throw new NotFoundError({
                entity: 'Component',
                id: 'id' in target ? target.id : target.slug,
              })
            }
            const rows = await tx
              .select()
              .from(t.componentHistory)
              .where(eq(t.componentHistory.componentId, component.id))
              .orderBy(desc(t.componentHistory.createdAt))
              .limit(Math.max(1, Math.min(MAX_CHANGES_PER_COMPONENT, Math.round(limit))))
            return rows.map(mapHistoryRow)
          }),
        catch: notFoundOr('Failed to list component history'),
      }),

    getGraphHistory: ({ graph: slugOrId, period: input, keys }) =>
      Effect.tryPromise({
        try: () => {
          const read = async (tx: ReadDb) => {
            const { graph } = pickGraph(await readGraphs(tx, t), slugOrId)
            const components = await readComponents(tx, t, graph.id)
            const componentIds = components.map((c) => c.id)
            const { entries, recordedFrom, period } = await readHistory(tx, t, componentIds, input)
            return {
              ...period,
              components,
              tags: await readTags(tx, t, graph.id),
              entries,
              recordedFrom,
              series: await readSeriesTx(tx, t, { ...period, componentIds, keys }, period.nowMs),
            }
          }
          return keys.length === 0 ? store.snapshot(read) : withAllChecks(store, read)
        },
        catch: notFoundOr('Failed to load the history of a graph'),
      }),

    getNodeHistory: ({ componentId, period: input, checksLimit }) =>
      Effect.tryPromise({
        try: () =>
          withAllChecks(store, async (tx) => {
            const { entries, recordedFrom, period } = await readHistory(tx, t, [componentId], input)
            const from = recordedFrom.get(componentId)
            if (from === undefined) {
              throw new NotFoundError({ entity: 'Component', id: componentId })
            }
            const series = await readSeriesTx(
              tx,
              t,
              { ...period, componentIds: [componentId], keys: null },
              period.nowMs,
            )
            return {
              ...period,
              entries,
              recordedFrom: from,
              series: series.get(componentId) ?? {},
              checks: await listChecksTx(
                tx,
                t,
                { ...period, componentId, limit: checksLimit },
                period.nowMs,
              ),
            }
          }),
        catch: notFoundOr('Failed to load the history of a component'),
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
