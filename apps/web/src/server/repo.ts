import crypto from 'node:crypto'
import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm'
import { Context, Effect, Layer, Schema } from 'effect'
import { getStore, type ReadDb, type Store, type Tables, type TxDb } from '@/db/client'
import * as schema from '@/db/schema'
import type { DependencyTypeEnum } from '@/db/schema'
import { defaultAlertLevel } from '@/domain/alert-tags'
import type { DependencyImpact } from '@/domain/impact'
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
  GraphComponentInput,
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
  isOnGraph,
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

/** Everything there is. A graph shows the components that have its id in `graphIds`. */
export interface MeshState {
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
  /** With a graph, only a component on it. */
  | { readonly slug: string; readonly graphId?: string | undefined }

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

export interface ComponentChangeWithMeshResult<E extends ComponentEdit = ComponentEdit>
  extends ComponentChangeResult<E> {
  readonly mesh: MeshState
}

export interface DependencyEdit {
  readonly impact?: DependencyImpact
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

export interface DependencyChangeWithMeshResult<E extends DependencyEdit = DependencyEdit>
  extends DependencyChangeResult<E> {
  readonly mesh: MeshState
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
    options: { readonly includeMesh: true },
  ): Effect.Effect<ComponentChangeWithMeshResult<E>, DomainError>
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
    options: { readonly includeMesh: true },
  ): Effect.Effect<DependencyChangeWithMeshResult<E>, DomainError>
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
  /** Its components stay, unless the ones that are on no other graph are to go with it. */
  readonly deleteGraph: (
    id: string,
    options?: { readonly deleteOwnComponents?: boolean },
  ) => Effect.Effect<void, ValidationError | NotFoundError | DbError>
  /**
   * The graph that `pickGraph` finds and the whole mesh, from the same moment. The components have
   * their positions on this graph.
   */
  readonly getGraphState: (
    graph?: string,
    userSub?: string,
  ) => Effect.Effect<MeshState & SelectedGraph, NotFoundError | DbError>
  readonly listTags: () => Effect.Effect<ReadonlyArray<TagItem>, DbError>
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
  readonly createCustomField: (
    input: CreateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, ConflictError | DbError>
  readonly updateCustomField: (
    input: UpdateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, NotFoundError | DbError>
  readonly deleteCustomField: (
    id: string,
  ) => Effect.Effect<void, NotFoundError | DbError>
  readonly listComponents: () => Effect.Effect<ReadonlyArray<ComponentItem>, DbError>
  readonly getComponentById: (
    id: string,
  ) => Effect.Effect<ComponentItem, NotFoundError | DbError>
  /** Puts it on a graph. Also records that and by whom it was created. */
  readonly createComponent: (
    input: CreateComponentInput,
    actor: string,
  ) => Effect.Effect<ComponentItem, ConflictError | NotFoundError | DbError>
  /** Deletes it from every graph, with its dependencies and history. */
  readonly deleteComponent: (
    target: ComponentTarget,
  ) => Effect.Effect<ComponentItem, NotFoundError | DbError>
  /** No change if it is there already. */
  readonly addToGraph: (
    input: GraphComponentInput,
  ) => Effect.Effect<void, NotFoundError | DbError>
  /** The component and its dependencies stay, on other graphs or on none. */
  readonly removeFromGraph: (
    input: GraphComponentInput,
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
      /** Given: rejects a second dependency between the same components. */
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
  /**
   * Makes the graph show what the file has. Components, tags and custom fields that exist already
   * are updated; components that leave the graph are deleted unless another graph has them.
   */
  readonly replaceGraph: (
    graph: GraphExportV1,
    actorName: string,
    graphId?: string,
  ) => Effect.Effect<ImportGraphSummary, NotFoundError | DbError>
  /** The latest entries of one component, newest first. */
  readonly listComponentHistory: (
    target: ComponentTarget,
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

// The dependencies.type column keeps the original four values (hard, degraded, async, deployment)
// because the mapping is 1:1, rolling updates on PostgreSQL run 0.3.0 and this version side by
// side, and keeping the column avoids a migration and stays reversible. Everything above the repo
// layer only knows DependencyImpact.
const STORED_TYPE_TO_IMPACT: Readonly<Record<DependencyTypeEnum, DependencyImpact>> = {
  hard: 'hard',
  degraded: 'partial',
  async: 'performance',
  deployment: 'soft',
}

const IMPACT_TO_STORED_TYPE: Readonly<Record<DependencyImpact, DependencyTypeEnum>> = {
  hard: 'hard',
  partial: 'degraded',
  performance: 'async',
  soft: 'deployment',
}

function mapDependencyRow(
  row: Tables['dependencies']['$inferSelect'],
  tagIds: ReadonlyArray<string>,
): DependencyItem {
  return {
    id: row.id,
    sourceId: row.sourceId,
    targetId: row.targetId,
    impact: STORED_TYPE_TO_IMPACT[row.type],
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
  const [created] = await tx
    .insert(t.tags)
    .values(buildTagRow(input, new Date().toISOString()))
    .onConflictDoNothing()
    .returning()
  if (created) return mapTagRow(created)
  const [existing] = await tx
    .select()
    .from(t.tags)
    .where(and(eq(t.tags.scope, input.scope), eq(t.tags.slug, input.slug)))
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

async function readTags(db: ReadDb, t: Tables): Promise<ReadonlyArray<TagItem>> {
  const rows = await db
    .select()
    .from(t.tags)
    .orderBy(asc(t.tags.scope), asc(t.tags.name), asc(t.tags.slug))
  return rows.map(mapTagRow)
}

// The readers of components and dependencies need several queries, so only inside a transaction do an
// item and its tags come from the same moment. They name their order, because PostgreSQL returns a
// row in another place after each update, and the automatic layout of the map follows the order.
// Dependencies come in the order they were added: an import gives all of them the same time.
// SQLite numbers its rows in `rowid`, and the first PostgreSQL migration adds a column like it.
async function readComponents(
  db: ReadDb,
  t: Tables,
  /** The graph whose positions to read. */
  graphId?: string,
): Promise<ReadonlyArray<ComponentItem>> {
  const rows = await db.select().from(t.components).orderBy(asc(t.components.slug))
  const tagRows = await db.select().from(t.componentTags).orderBy(asc(t.componentTags.tagId))
  const placeRows = await db
    .select()
    .from(t.componentGraphs)
    .orderBy(asc(t.componentGraphs.createdAt), asc(t.componentGraphs.graphId))
  const tagsByComp = groupTagIds(tagRows, (j) => j.componentId)
  const placesByComp = new Map<string, typeof placeRows>()
  for (const row of placeRows) {
    const list = placesByComp.get(row.componentId)
    if (list) list.push(row)
    else placesByComp.set(row.componentId, [row])
  }
  return rows.map((r) => {
    const places = placesByComp.get(r.id) ?? []
    const here = places.find((p) => p.graphId === graphId)
    return {
      ...mapComponentRow(r, tagsByComp.get(r.id) ?? []),
      graphIds: places.map((p) => p.graphId),
      posX: here?.posX ?? null,
      posY: here?.posY ?? null,
    }
  })
}

async function readDependencies(db: ReadDb, t: Tables): Promise<ReadonlyArray<DependencyItem>> {
  const rows = await db.select().from(t.dependencies).orderBy(sql`rowid`)
  const tagRows = await db.select().from(t.dependencyTags).orderBy(asc(t.dependencyTags.tagId))
  const tagsByDep = groupTagIds(tagRows, (j) => j.dependencyId)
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

async function requireGraphTx(tx: TxDb, t: Tables, graphId: string): Promise<void> {
  const [graph] = await tx
    .select({ id: t.graphs.id })
    .from(t.graphs)
    .where(eq(t.graphs.id, graphId))
  if (!graph) throw new NotFoundError({ entity: 'Graph', id: graphId })
}

async function findComponentRow(db: ReadDb, t: Tables, target: ComponentTarget) {
  const [row] = await db
    .select()
    .from(t.components)
    .where('id' in target ? eq(t.components.id, target.id) : eq(t.components.slug, target.slug))
  if (row && !('id' in target) && target.graphId !== undefined) {
    const [place] = await db
      .select({ graphId: t.componentGraphs.graphId })
      .from(t.componentGraphs)
      .where(
        and(
          eq(t.componentGraphs.componentId, row.id),
          eq(t.componentGraphs.graphId, target.graphId),
        ),
      )
    if (place) return row
  } else if (row) {
    return row
  }
  throw new NotFoundError({
    entity: 'Component',
    id: 'id' in target ? target.id : target.slug,
  })
}

const notFoundOr = (message: string) => (cause: unknown) =>
  cause instanceof NotFoundError ? cause : new DbError({ message, cause })

async function readMesh(
  db: ReadDb,
  t: Tables,
  graphId?: string,
  userSub?: string,
): Promise<MeshState> {
  const tags = await readTags(db, t)
  const fieldRows = await db
    .select()
    .from(t.customFields)
    .orderBy(asc(t.customFields.scope), asc(t.customFields.label), asc(t.customFields.key))
  const components = await readComponents(db, t, graphId)
  const dependencies = await readDependencies(db, t)
  const eventRows = await db
    .select()
    .from(t.downtimeEvents)
    .orderBy(desc(t.downtimeEvents.startsAt), asc(t.downtimeEvents.id))
  const scheduleRows = await db
    .select()
    .from(t.tagSchedules)
    .orderBy(asc(t.tagSchedules.startsAt), asc(t.tagSchedules.id))
  const subRows =
    userSub === undefined
      ? []
      : await db.select().from(t.subscriptions).where(eq(t.subscriptions.userSub, userSub))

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
    options?: { readonly includeMesh?: boolean },
  ) =>
    Effect.tryPromise({
      try: async () => {
        const result = await store.transaction(async (tx) => {
          const row = await findComponentRow(tx, t, target)
          const joinRows = await tx
            .select({ tagId: t.componentTags.tagId })
            .from(t.componentTags)
            .where(eq(t.componentTags.componentId, row.id))
            .orderBy(asc(t.componentTags.tagId))
          const component = mapComponentRow(
            row,
            joinRows.map((j) => j.tagId),
          )
          const tags = await readTags(tx, t)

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
                resolved = await ensureTagTx(tx, t, tagInput)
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
          const answer = options?.includeMesh
            ? { ...base, mesh: await readMesh(tx, t) }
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
    options?: { readonly includeMesh?: boolean },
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
          const tags = await readTags(tx, t)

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
          let nextImpact = dependency.impact
          const rowPatch: Partial<Tables['dependencies']['$inferInsert']> = {}
          if (edit.customFields !== undefined) {
            const nextJson = JSON.stringify(edit.customFields)
            if (nextJson !== depRow.customFieldsJson) {
              rowPatch.customFieldsJson = nextJson
            }
            nextCustomFields = edit.customFields
          }
          if (edit.impact !== undefined) {
            const nextStoredType = IMPACT_TO_STORED_TYPE[edit.impact]
            if (nextStoredType !== depRow.type) {
              rowPatch.type = nextStoredType
            }
            nextImpact = edit.impact
          }
          if (Object.keys(rowPatch).length > 0) {
            await tx
              .update(t.dependencies)
              .set(rowPatch)
              .where(eq(t.dependencies.id, dependency.id))
          }

          const updatedDependency: DependencyItem = {
            ...dependency,
            impact: nextImpact,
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
          if (options?.includeMesh) {
            return {
              ...base,
              mesh: await readMesh(tx, t),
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

    deleteGraph: (id, options) =>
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
            if (options?.deleteOwnComponents) {
              const own = (await readComponents(tx, t)).filter(
                (c) => isOnGraph(c, id) && c.graphIds?.length === 1,
              )
              await tx.delete(t.components).where(
                inArray(
                  t.components.id,
                  own.map((c) => c.id),
                ),
              )
            }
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
            return { ...selected, ...(await readMesh(tx, t, selected.graph.id, userSub)) }
          }),
        catch: notFoundOr('Failed to load graph state'),
      }),

    listTags: () =>
      Effect.tryPromise({
        try: () => readTags(db, t),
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
        catch: (cause) => new DbError({ message: 'Failed to ensure tag', cause }),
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

    listComponents: () =>
      Effect.tryPromise({
        try: () => store.snapshot((tx) => readComponents(tx, t)),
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
              slug: input.slug,
              name: input.name,
              team: input.team,
              ownerGroup: input.ownerGroup,
              description: input.description,
              tier: input.tier,
              customFieldsJson: JSON.stringify(input.customFields),
              historyFrom: now,
              createdAt: now,
              updatedAt: now,
            }
            const graphId = input.graphId ?? schema.DEFAULT_GRAPH_ID
            const uniqueTags = Array.from(new Set(input.tagIds))
            await requireGraphTx(tx, t, graphId)
            await tx.insert(t.components).values(row)
            await tx.insert(t.componentGraphs).values({ componentId: id, graphId, createdAt: now })
            if (uniqueTags.length > 0) {
              await tx.insert(t.componentTags).values(
                uniqueTags.map((tagId) => ({
                  id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                  componentId: id,
                  tagId,
                })),
              )
            }
            const created = { ...mapComponentRow(row, uniqueTags), graphIds: [graphId] }
            await recordHistoryTx(tx, t, {
              componentId: id,
              kind: 'created',
              actor,
              tags: await readTags(tx, t),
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

    deleteComponent: (target) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const row = await findComponentRow(tx, t, target)
            // Edges, tags, events, history and schedules go with it (ON DELETE CASCADE).
            await tx.delete(t.components).where(eq(t.components.id, row.id))
            return mapComponentRow(row, [])
          }),
        catch: notFoundOr('Failed to delete component'),
      }),

    addToGraph: ({ componentId, graphId }) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            await requireGraphTx(tx, t, graphId)
            await findComponentRow(tx, t, { id: componentId })
            await tx
              .insert(t.componentGraphs)
              .values({ componentId, graphId, createdAt: new Date().toISOString() })
              .onConflictDoNothing()
          }),
        catch: notFoundOr('Failed to add the component to the graph'),
      }),

    removeFromGraph: ({ componentId, graphId }) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const deleted = await tx
              .delete(t.componentGraphs)
              .where(
                and(
                  eq(t.componentGraphs.componentId, componentId),
                  eq(t.componentGraphs.graphId, graphId),
                ),
              )
              .returning({ id: t.componentGraphs.componentId })
            if (deleted.length === 0) {
              throw new NotFoundError({ entity: 'Component', id: componentId })
            }
          }),
        catch: notFoundOr('Failed to remove the component from the graph'),
      }),

    saveComponentPositions: (params) =>
      Effect.tryPromise({
        try: () =>
          store.transaction(async (tx) => {
            const now = new Date().toISOString()
            if (params.clearAll) {
              await tx
                .update(t.componentGraphs)
                .set({ posX: null, posY: null })
                .where(eq(t.componentGraphs.graphId, params.graphId))
            }
            for (const pos of params.positions) {
              await tx
                .update(t.componentGraphs)
                .set({ posX: pos.x, posY: pos.y })
                .where(
                  and(
                    eq(t.componentGraphs.componentId, pos.componentId),
                    eq(t.componentGraphs.graphId, params.graphId),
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
            if (input.rejectDuplicateMessage) {
              const [existing] = await tx
                .select({ id: t.dependencies.id })
                .from(t.dependencies)
                .where(
                  and(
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
              sourceId: input.sourceId,
              targetId: input.targetId,
              type: IMPACT_TO_STORED_TYPE[input.impact],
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
                type: IMPACT_TO_STORED_TYPE[input.impact],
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
            const before = await readMesh(tx, t)
            const componentBySlug = new Map(before.components.map((c) => [c.slug, c]))
            const imported = new Set(graph.components.map((c) => c.slug))

            // 1. Tags and custom fields. Other graphs may use the ones the file does not have.
            const tagIds = new Map(before.tags.map((tag) => [`${tag.scope}:${tag.slug}`, tag.id]))
            for (const tag of graph.tags) {
              const key = `${tag.scope}:${tag.slug}`
              const row = buildTagRow(tag, now)
              const id = tagIds.get(key)
              if (id === undefined) {
                await tx.insert(t.tags).values(row)
                tagIds.set(key, row.id)
              } else {
                const { id: _id, createdAt: _createdAt, ...values } = row
                await tx.update(t.tags).set(values).where(eq(t.tags.id, id))
              }
            }
            const tagIdsOf = (scope: TagItem['scope'], slugs: ReadonlyArray<string>) =>
              Array.from(new Set(slugs)).flatMap((slug) => tagIds.get(`${scope}:${slug}`) ?? [])

            for (const field of graph.customFields) {
              const values = {
                scope: field.scope,
                key: field.key,
                label: field.label,
                fieldType: field.fieldType,
                optionsJson: JSON.stringify(field.options),
                showOnGraph: field.showOnGraph,
                computedRuleJson: field.computedRule ? JSON.stringify(field.computedRule) : null,
                updatedAt: now,
              }
              await tx
                .insert(t.customFields)
                .values({
                  id: `cf-${field.scope === 'node' ? 'n' : 'd'}-${crypto.randomUUID().slice(0, 8)}`,
                  createdAt: now,
                  ...values,
                })
                .onConflictDoUpdate({
                  target: [t.customFields.scope, t.customFields.key],
                  set: values,
                })
            }

            // 2. Components that leave the graph
            const wereHere = before.components.filter((c) => isOnGraph(c, graphId))
            const leaving = wereHere.filter((c) => !imported.has(c.slug))
            await tx.delete(t.components).where(
              inArray(
                t.components.id,
                leaving.filter((c) => c.graphIds?.length === 1).map((c) => c.id),
              ),
            )
            await tx.delete(t.componentGraphs).where(
              and(
                eq(t.componentGraphs.graphId, graphId),
                inArray(
                  t.componentGraphs.componentId,
                  leaving.map((c) => c.id),
                ),
              ),
            )

            // 3. Components with their tags
            const allTags = await readTags(tx, t)
            const componentIds = new Map<string, string>()
            for (const comp of graph.components) {
              const existing = componentBySlug.get(comp.slug)
              const id = existing?.id ?? `cmp-${crypto.randomUUID().slice(0, 8)}`
              componentIds.set(comp.slug, id)
              const values = {
                name: comp.name,
                team: comp.team,
                ownerGroup: comp.ownerGroup,
                description: comp.description,
                tier: comp.tier,
                customFieldsJson: JSON.stringify(comp.customFields),
                updatedAt: now,
              }
              if (existing) {
                await tx.update(t.components).set(values).where(eq(t.components.id, id))
                await tx.delete(t.componentTags).where(eq(t.componentTags.componentId, id))
              } else {
                await tx
                  .insert(t.components)
                  .values({ id, slug: comp.slug, historyFrom: now, createdAt: now, ...values })
              }
              await tx
                .insert(t.componentGraphs)
                .values({ componentId: id, graphId, createdAt: now })
                .onConflictDoNothing()
              const nextTagIds = tagIdsOf('node', comp.tags)
              if (nextTagIds.length > 0) {
                await tx.insert(t.componentTags).values(
                  nextTagIds.map((tagId) => ({
                    id: `ct-${crypto.randomUUID().slice(0, 8)}`,
                    componentId: id,
                    tagId,
                  })),
                )
              }
              await recordHistoryTx(tx, t, {
                componentId: id,
                kind: 'import',
                actor: actorName,
                tags: allTags,
                before: existing ?? { tagIds: [], customFields: {} },
                after: { tagIds: nextTagIds, customFields: comp.customFields },
              })
            }

            // 4. Dependencies. The file replaces the ones the graph showed between its components.
            // Two components may have several, even with the same impact, so each of the file takes
            // over one that is there: the one with the same description, or else another with the
            // same impact.
            const keyOf = (d: Pick<DependencyItem, 'sourceId' | 'targetId' | 'impact'>) =>
              `${d.sourceId}>${d.targetId}:${d.impact}`
            const unclaimed = new Map<string, Array<DependencyItem>>()
            for (const d of before.dependencies) {
              unclaimed.set(keyOf(d), [...(unclaimed.get(keyOf(d)) ?? []), d])
            }
            const wanted = graph.dependencies.flatMap((dep) => {
              const sourceId = componentIds.get(dep.source)
              const targetId = componentIds.get(dep.target)
              return sourceId && targetId ? [{ ...dep, sourceId, targetId }] : []
            })
            const claim = (
              dep: (typeof wanted)[number],
              fits: (d: DependencyItem) => boolean,
            ): DependencyItem | undefined => {
              const candidates = unclaimed.get(keyOf(dep)) ?? []
              const index = candidates.findIndex(fits)
              return index < 0 ? undefined : candidates.splice(index, 1)[0]
            }
            const same = wanted.map((dep) =>
              claim(dep, (d) => d.impactDescription === dep.impactDescription),
            )
            for (const [index, dep] of wanted.entries()) {
              const existing = same[index] ?? claim(dep, () => true)
              const id = existing?.id ?? `dep-${crypto.randomUUID().slice(0, 8)}`
              // Added again, so that they come in the order of the file.
              await tx.delete(t.dependencies).where(eq(t.dependencies.id, id))
              await tx.insert(t.dependencies).values({
                id,
                sourceId: dep.sourceId,
                targetId: dep.targetId,
                type: IMPACT_TO_STORED_TYPE[dep.impact],
                impactDescription: dep.impactDescription,
                customFieldsJson: JSON.stringify(dep.customFields),
                createdAt: existing?.createdAt ?? now,
              })
              const nextTagIds = tagIdsOf('dependency', dep.tags)
              if (nextTagIds.length > 0) {
                await tx.insert(t.dependencyTags).values(
                  nextTagIds.map((tagId) => ({
                    id: `dt-${crypto.randomUUID().slice(0, 8)}`,
                    dependencyId: id,
                    tagId,
                  })),
                )
              }
            }
            const stayed = new Set(wereHere.filter((c) => imported.has(c.slug)).map((c) => c.id))
            await tx.delete(t.dependencies).where(
              inArray(
                t.dependencies.id,
                [...unclaimed.values()]
                  .flat()
                  .filter((d) => stayed.has(d.sourceId) && stayed.has(d.targetId))
                  .map((d) => d.id),
              ),
            )

            // 5. Events and tag schedules: the ones in the file, or else those there are
            const ids = [...componentIds.values()]
            let eventCount = before.events.filter((e) => ids.includes(e.componentId)).length
            if (graph.events !== null) {
              await tx.delete(t.downtimeEvents).where(inArray(t.downtimeEvents.componentId, ids))
              eventCount = 0
              for (const evt of graph.events) {
                const componentId = componentIds.get(evt.component)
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
            }
            if (graph.tagSchedules !== undefined) {
              await tx.delete(t.tagSchedules).where(inArray(t.tagSchedules.componentId, ids))
              for (const sch of graph.tagSchedules) {
                const componentId = componentIds.get(sch.component)
                const tagId = tagIds.get(`node:${sch.tag}`)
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
            }

            const subscriptions = await tx
              .select({ id: t.subscriptions.id })
              .from(t.subscriptions)
              .where(inArray(t.subscriptions.componentId, ids))
            return {
              tags: graph.tags.length,
              customFields: graph.customFields.length,
              components: graph.components.length,
              dependencies: graph.dependencies.length,
              events: eventCount,
              preservedSubscriptions: subscriptions.length,
            }
          }),
        catch: notFoundOr('Failed to import graph JSON'),
      }),

    listComponentHistory: (target, limit = 100) =>
      Effect.tryPromise({
        try: () =>
          store.snapshot(async (tx) => {
            const component = await findComponentRow(tx, t, target)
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
            const components = (await readComponents(tx, t, graph.id)).filter((c) =>
              isOnGraph(c, graph.id),
            )
            const componentIds = components.map((c) => c.id)
            const { entries, recordedFrom, period } = await readHistory(tx, t, componentIds, input)
            return {
              ...period,
              components,
              tags: await readTags(tx, t),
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
