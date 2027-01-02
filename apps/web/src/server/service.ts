import { Context, Effect, Layer } from 'effect'
import { DEFAULT_GRAPH_ID } from '@/db/schema'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  type DomainError,
} from '@/domain/errors'
import {
  evaluateComputedFields,
  type ComputedFieldsByComponent,
} from '@/domain/computed-fields'
import {
  evaluateComputedTags,
  type ComputedTagsResult,
} from '@/domain/computed-tags'
import {
  ALERTS_MUTED_TAG,
  JOB_FAILING_TAG,
  JOB_TAGS,
  STATUS_TAG_DOWN,
  STATUS_TAG_UP,
  jobTagSlug,
  parseDownTags,
} from '@/domain/alert-tags'
import {
  findActiveDownComponentIds,
  getCheckinMaxAgeMinutes,
  isCheckinOverdue,
} from '@/domain/alerts'
import { isValidCustomFieldKey, mergeCustomFields } from '@/domain/field-groups'
import { impactToLegacyType } from '@/domain/impact'
import { buildMeshHistory, type MeshHistory } from '@/domain/mesh-history'
import {
  isJobFailing,
  isJobOverdue,
  jobField,
  listJobs,
  type ComponentJob,
} from '@/domain/jobs'
import {
  buildGraphExport,
  parseAndValidateGraphJson,
} from '@/domain/graph-json'
import {
  isLatencyKey,
  limitChanges,
} from '@/domain/history'
import {
  computeImpactPropagation,
  type PropagationSnapshot,
} from '@/domain/propagation'
import {
  evaluateTagSchedules,
  formatMinutesCompact,
  type TagScheduleEvaluation,
} from '@/domain/tag-schedules'
import { isOnGraph } from '@/domain/schema'
import type {
  ApiEdgeItem,
  ApiNodeItem,
  ApplyNodeProbeStatusInput,
  ApplyNodeProbeStatusResult,
  CheckinBody,
  ComponentHistoryEntry,
  GetMeshHistoryInput,
  GetNodeHistoryInput,
  NodeHistory,
  ComponentItem,
  CreateComponentInput,
  CreateCustomFieldInput,
  CreateDependencyInput,
  CreateEdgeBody,
  CreateEventInput,
  CreateGraphInput,
  CreateNodeBody,
  CreateTagInput,
  CreateTagScheduleInput,
  CustomFieldDef,
  CustomFieldsMap,
  DeleteGraphInput,
  DependencyItem,
  DowntimeEventItem,
  GraphComponentInput,
  GraphExportV1,
  GraphItem,
  ImportGraphInput,
  ImportGraphSummary,
  PatchEdgeMetaInput,
  PatchNodeMetaInput,
  ProbeAutoCreateTag,
  SaveComponentPositionsInput,
  SessionUser,
  SetAlertsMutedInput,
  SetComponentCustomFieldsInput,
  SetComponentTagsInput,
  SetDependencyCustomFieldsInput,
  SetDependencyTagsInput,
  SubscriptionItem,
  TagItem,
  TagScheduleItem,
  TagScope,
  ToggleSubscriptionInput,
  UpdateCustomFieldInput,
  UpdateDependencyInput,
  UpdateEventStatusInput,
  UpdateGraphInput,
  UpdateTagInput,
  UpdateTagScheduleInput,
} from '@/domain/schema'
import { parseHexColor } from '@/domain/tag-style'
import {
  canCreateComponent,
  canManageComponent,
  canManageDependencies,
  canManageSubscriptions,
  canManageTags,
} from './rbac'
import { publishMeshEvent } from './realtime'
import {
  BlastMeshRepo,
  pickGraph,
  type ComponentChangeResult,
  type ComponentEdit,
  type ComponentTarget,
  type MeshState,
} from './repo'

/** All components with what links them and happens to them, whatever graphs they are on. */
export interface Mesh {
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tagSchedules: ReadonlyArray<TagScheduleItem>
}

/**
 * One graph: its components, the dependencies between them, their schedules, and the events that
 * touch them. What is computed covers the whole mesh, because an outage also comes through
 * components that the graph does not show.
 */
export interface MeshSnapshot extends Mesh {
  readonly mesh: Mesh
  readonly graph: GraphItem
  readonly graphs: ReadonlyArray<GraphItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly tagScheduleEval: TagScheduleEvaluation
  readonly subscriptions: ReadonlyArray<SubscriptionItem>
  readonly downComponentIds: ReadonlyArray<string>
  readonly propagation: PropagationSnapshot
  readonly computedFields: ComputedFieldsByComponent
  readonly computedTags: ComputedTagsResult
}

export interface BlastMeshServiceShape {
  readonly listGraphs: () => Effect.Effect<ReadonlyArray<GraphItem>, DomainError>
  readonly createGraph: (
    user: SessionUser | null,
    input: CreateGraphInput,
  ) => Effect.Effect<GraphItem, DomainError>
  readonly updateGraph: (
    user: SessionUser | null,
    input: UpdateGraphInput,
  ) => Effect.Effect<GraphItem, DomainError>
  readonly deleteGraph: (
    user: SessionUser | null,
    input: DeleteGraphInput,
  ) => Effect.Effect<void, DomainError>
  readonly addToGraph: (
    user: SessionUser | null,
    input: GraphComponentInput,
  ) => Effect.Effect<void, DomainError>
  readonly removeFromGraph: (
    user: SessionUser | null,
    input: GraphComponentInput,
  ) => Effect.Effect<void, DomainError>
  readonly getMeshSnapshot: (
    user: SessionUser | null,
    graphSlug?: string,
    nowMs?: number,
  ) => Effect.Effect<MeshSnapshot, DomainError>
  readonly saveComponentPositions: (
    user: SessionUser | null,
    input: SaveComponentPositionsInput,
  ) => Effect.Effect<void, DomainError>
  readonly createTag: (
    user: SessionUser | null,
    input: CreateTagInput,
  ) => Effect.Effect<TagItem, DomainError>
  readonly updateTag: (
    user: SessionUser | null,
    input: UpdateTagInput,
  ) => Effect.Effect<TagItem, DomainError>
  readonly deleteTag: (
    user: SessionUser | null,
    id: string,
  ) => Effect.Effect<void, DomainError>
  readonly createCustomField: (
    user: SessionUser | null,
    input: CreateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, DomainError>
  readonly updateCustomField: (
    user: SessionUser | null,
    input: UpdateCustomFieldInput,
  ) => Effect.Effect<CustomFieldDef, DomainError>
  readonly deleteCustomField: (
    user: SessionUser | null,
    id: string,
  ) => Effect.Effect<void, DomainError>
  readonly createComponent: (
    user: SessionUser | null,
    input: CreateComponentInput,
  ) => Effect.Effect<ComponentItem, DomainError>
  /** Deletes it from every graph, with its dependencies, events and history. */
  readonly deleteComponent: (
    user: SessionUser | null,
    target: ComponentTarget,
  ) => Effect.Effect<ComponentItem, DomainError>
  readonly setComponentTags: (
    user: SessionUser | null,
    input: SetComponentTagsInput,
  ) => Effect.Effect<ReadonlyArray<string>, DomainError>
  readonly setComponentCustomFields: (
    user: SessionUser | null,
    input: SetComponentCustomFieldsInput,
  ) => Effect.Effect<CustomFieldsMap, DomainError>
  readonly createDependency: (
    user: SessionUser | null,
    input: CreateDependencyInput,
  ) => Effect.Effect<DependencyItem, DomainError>
  readonly updateDependency: (
    user: SessionUser | null,
    input: UpdateDependencyInput,
  ) => Effect.Effect<DependencyItem, DomainError>
  readonly deleteDependency: (
    user: SessionUser | null,
    id: string,
  ) => Effect.Effect<void, DomainError>
  readonly setDependencyTags: (
    user: SessionUser | null,
    input: SetDependencyTagsInput,
  ) => Effect.Effect<ReadonlyArray<string>, DomainError>
  readonly setDependencyCustomFields: (
    user: SessionUser | null,
    input: SetDependencyCustomFieldsInput,
  ) => Effect.Effect<CustomFieldsMap, DomainError>
  readonly createEvent: (
    user: SessionUser | null,
    input: CreateEventInput,
  ) => Effect.Effect<DowntimeEventItem, DomainError>
  readonly updateEventStatus: (
    user: SessionUser | null,
    input: UpdateEventStatusInput,
  ) => Effect.Effect<DowntimeEventItem, DomainError>
  readonly createTagSchedule: (
    user: SessionUser | null,
    input: CreateTagScheduleInput,
  ) => Effect.Effect<TagScheduleItem, DomainError>
  readonly updateTagSchedule: (
    user: SessionUser | null,
    input: UpdateTagScheduleInput,
  ) => Effect.Effect<TagScheduleItem, DomainError>
  readonly deleteTagSchedule: (
    user: SessionUser | null,
    id: string,
  ) => Effect.Effect<void, DomainError>
  readonly toggleSubscription: (
    user: SessionUser | null,
    input: ToggleSubscriptionInput,
  ) => Effect.Effect<{ readonly monitored: boolean }, DomainError>
  readonly exportGraph: (options?: {
    readonly includeEvents?: boolean
    readonly graphSlug?: string
  }) => Effect.Effect<GraphExportV1, DomainError>
  readonly importGraph: (
    user: SessionUser | null,
    input: ImportGraphInput,
  ) => Effect.Effect<ImportGraphSummary, DomainError>
  readonly listNodesForApi: (
    graphSlug?: string,
  ) => Effect.Effect<ReadonlyArray<ApiNodeItem>, DomainError>
  readonly getNodeForApi: (
    slug: string,
    graphSlug?: string,
  ) => Effect.Effect<ApiNodeItem, DomainError>
  readonly patchNodeMeta: (
    user: SessionUser | null,
    input: PatchNodeMetaInput & { readonly graphSlug?: string },
  ) => Effect.Effect<ApiNodeItem, DomainError>
  readonly listEdgesForApi: (
    graphSlug?: string,
  ) => Effect.Effect<ReadonlyArray<ApiEdgeItem>, DomainError>
  readonly patchEdgeMeta: (
    user: SessionUser | null,
    input: PatchEdgeMetaInput,
  ) => Effect.Effect<ApiEdgeItem, DomainError>
  readonly applyNodeProbeStatus: (
    user: SessionUser | null,
    input: ApplyNodeProbeStatusInput & { readonly graphSlug?: string },
  ) => Effect.Effect<ApplyNodeProbeStatusResult, DomainError>
  /** Authorization happens in the route: the check-in token has no user session. */
  readonly recordCheckin: (
    input: CheckinBody & {
      readonly slug: string
      /** A job of the component; without it the component itself is the job. */
      readonly job?: string | undefined
      readonly graphSlug?: string | undefined
    },
  ) => Effect.Effect<ApplyNodeProbeStatusResult, DomainError>
  /** Marks components and jobs whose check-in deadline has passed; returns `slug` or `slug#job`. */
  readonly markOverdueCheckins: (
    nowMs: number,
  ) => Effect.Effect<ReadonlyArray<string>, DomainError>
  readonly createNodeForApi: (
    user: SessionUser | null,
    input: CreateNodeBody & { readonly graphSlug?: string },
  ) => Effect.Effect<ApiNodeItem, DomainError>
  /** Puts a node on a graph or takes it off. Answers with the graphs it is on then. */
  readonly setNodeOnGraph: (
    user: SessionUser | null,
    input: { readonly slug: string; readonly graphSlug: string; readonly shown: boolean },
  ) => Effect.Effect<{ readonly slug: string; readonly graphs: ReadonlyArray<string> }, DomainError>
  readonly deleteNode: (
    user: SessionUser | null,
    slug: string,
    graphSlug?: string,
  ) => Effect.Effect<{ readonly deleted: string }, DomainError>
  readonly createEdgeForApi: (
    user: SessionUser | null,
    input: CreateEdgeBody & { readonly graphSlug?: string },
  ) => Effect.Effect<ApiEdgeItem, DomainError>
  readonly setAlertsMuted: (
    user: SessionUser | null,
    input: SetAlertsMutedInput,
  ) => Effect.Effect<ReadonlyArray<string>, DomainError>
  /** What the history view needs to draw many components at once. */
  readonly getMeshHistory: (input: GetMeshHistoryInput) => Effect.Effect<MeshHistory, DomainError>
  readonly getNodeHistory: (input: GetNodeHistoryInput) => Effect.Effect<NodeHistory, DomainError>
  readonly listComponentHistory: (
    componentId: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DomainError>
  readonly listNodeHistoryBySlug: (
    slug: string,
    limit?: number,
    graphSlug?: string,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DomainError>
}

export class BlastMeshService extends Context.Service<
  BlastMeshService,
  BlastMeshServiceShape
>()('BlastMeshService') {}

const CHECKIN_ACTOR: SessionUser = {
  sub: 'checkin',
  name: 'Check-in',
  email: null,
  role: 'admin',
  groups: [],
  authMode: 'oidc',
}

const STATUS_TAG_UP_STYLE: ProbeAutoCreateTag = {
  name: 'Probe Up',
  description: 'Healthy: the probe or the last check-in succeeded.',
  color: '#16a34a',
  lineWidth: null,
  lineStyle: null,
}

const STATUS_TAG_DOWN_STYLE: ProbeAutoCreateTag = {
  name: 'Probe Down',
  description: 'Unreachable, failed, or missing an expected check-in.',
  color: '#ef4444',
  lineWidth: 4,
  lineStyle: 'solid',
}

const MUTED_TAG_INPUT: CreateTagInput = {
  scope: 'node',
  slug: ALERTS_MUTED_TAG,
  name: 'Alerts muted',
  description: 'No alerts are sent when this component is down. Its jobs still alert.',
  color: '#64748b',
  lineWidth: null,
  lineStyle: null,
  animationType: null,
  computedRule: null,
}

interface StatusEditInput {
  readonly statusTags: ReadonlyArray<string>
  readonly managedTags: ReadonlyArray<string>
  readonly autoCreateTag: ((slug: string) => ProbeAutoCreateTag) | null
  readonly customFields: Readonly<Record<string, string | number | boolean | null>> | null
}

interface StatusEdit extends ComponentEdit {
  readonly statusSlugs: ReadonlyArray<string>
}

const TAG_SLUG_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/

/** Newest checks listed for one component. */
const LISTED_CHECKS = 200

function assertValidTagStyle(color: string | null, lineWidth: number | null): void {
  if (color !== null && !parseHexColor(color)) {
    throw new ValidationError({
      message: 'Tag color must be a valid hex color (e.g. #2563eb).',
    })
  }
  if (
    lineWidth !== null &&
    (!Number.isInteger(lineWidth) || lineWidth < 1 || lineWidth > 5)
  ) {
    throw new ValidationError({
      message: 'Line width must be an integer between 1 and 5.',
    })
  }
}

function validateTagStyle(color: string | null, lineWidth: number | null) {
  try {
    assertValidTagStyle(color, lineWidth)
    return Effect.void
  } catch (err) {
    return Effect.fail(err as ValidationError)
  }
}

function normalizeAndValidateStatusSlugs(
  statusTags: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const statusSlugs = [...new Set(statusTags.map((t) => t.trim().toLowerCase()))]
  if (statusSlugs.some((t) => !TAG_SLUG_RE.test(t))) {
    throw new ValidationError({
      message:
        'statusTag must use lowercase letters, digits, hyphens, and optional dot-separated prefixes (e.g. probe.status.up).',
    })
  }
  return statusSlugs
}

function assertValidTagIdsForScope(
  tagIds: ReadonlyArray<string>,
  scope: TagScope,
  allTags: ReadonlyArray<TagItem>,
): ReadonlyArray<string> {
  if (tagIds.length === 0) return []
  const validSet = new Set(
    allTags
      .filter((t) => t.scope === scope && t.computedRule === null)
      .map((t) => t.id),
  )
  const invalid = tagIds.filter((id) => !validSet.has(id))
  if (invalid.length > 0) {
    throw new ValidationError({
      message: `Invalid or computed ${scope} tag ID(s): ${invalid.join(', ')}`,
    })
  }
  return Array.from(new Set(tagIds))
}

function buildStatusEdit(
  user: SessionUser | null,
  component: ComponentItem,
  tags: ReadonlyArray<TagItem>,
  input: StatusEditInput,
): StatusEdit {
  const statusSlugs = normalizeAndValidateStatusSlugs(input.statusTags)
  if (!canManageComponent(user, component)) {
    throw new ForbiddenError({
      message:
        'Valid API token or owner/admin session is required to update node probe status.',
    })
  }

  const nodeTagBySlug = new Map(
    tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
  )
  const existingStatusTagIds: Array<string> = []
  const newTags: Array<CreateTagInput> = []
  for (const statusSlug of statusSlugs) {
    const existing = nodeTagBySlug.get(statusSlug)
    if (existing && existing.computedRule !== null) {
      throw new ValidationError({
        message: `Tag "${statusSlug}" is a computed tag and cannot be assigned by a probe.`,
      })
    }
    if (existing) {
      existingStatusTagIds.push(existing.id)
    } else {
      const style = input.autoCreateTag?.(statusSlug)
      if (!style) {
        throw new NotFoundError({ entity: 'NodeTag', id: statusSlug })
      }
      assertValidTagStyle(style.color, style.lineWidth)
      newTags.push({
        scope: 'node',
        slug: statusSlug,
        name: style.name.trim() || statusSlug,
        description: style.description.trim(),
        color: style.color ? style.color.trim().toLowerCase() : null,
        lineWidth: style.lineWidth,
        lineStyle: style.lineStyle,
        animationType: null,
        computedRule: null,
      })
    }
  }

  const managedSlugs = new Set([
    ...input.managedTags.map((s) => s.trim().toLowerCase()),
    ...statusSlugs,
  ])
  const managedTagIds = new Set<string>()
  for (const managedSlug of managedSlugs) {
    const found = nodeTagBySlug.get(managedSlug)
    if (found) managedTagIds.add(found.id)
  }
  const preservedTagIds = component.tagIds.filter((id) => !managedTagIds.has(id))
  const nextCustomFields =
    input.customFields !== null
      ? mergeCustomFields(component.customFields, input.customFields)
      : undefined

  return {
    newTags,
    tagIds: [...preservedTagIds, ...existingStatusTagIds],
    ...(nextCustomFields !== undefined ? { customFields: nextCustomFields } : {}),
    history: { actor: user?.name ?? 'probe', probe: true },
    statusSlugs,
  }
}

/** Computes job fields and failing job tags from the current component inside a transaction. */
function buildJobsEdit(
  component: ComponentItem,
  tags: ReadonlyArray<TagItem>,
  fields: Readonly<Record<string, string | number | null>>,
): StatusEdit {
  const nextFields = mergeCustomFields(component.customFields, fields)
  const jobs = listJobs({ customFields: nextFields })
  return buildStatusEdit(CHECKIN_ACTOR, component, tags, {
    statusTags: jobs.filter(isJobFailing).map((job) => jobTagSlug(job, tags)),
    // Whatever a job of this component may have set earlier.
    managedTags: [
      ...Object.keys(JOB_TAGS),
      ...[...listJobs(component), ...jobs].flatMap((job) => [
        jobTagSlug({ ...job, status: 'overdue' }, tags),
        jobTagSlug({ ...job, status: 'fail' }, tags),
      ]),
    ],
    autoCreateTag: (slug) => JOB_TAGS[slug] ?? JOB_TAGS[JOB_FAILING_TAG]!,
    customFields: fields,
  })
}

function toProbeStatusResult(
  res: ComponentChangeResult<StatusEdit>,
): ApplyNodeProbeStatusResult {
  const tagSlugById = new Map(res.tags.map((t) => [t.id, t.slug]))
  const afterSlugs = res.component.tagIds
    .map((id) => tagSlugById.get(id))
    .filter((s): s is string => Boolean(s))
    .sort()
  return {
    componentId: res.component.id,
    slug: res.component.slug,
    statusTag: res.edit.statusSlugs[0] ?? null,
    tagChanged: res.tagChanged,
    tags: afterSlugs,
    customFields: res.component.customFields,
  }
}

/** The nodes as the API shows them, with what follows from the whole mesh. */
function toApiNodes(
  state: MeshState & { readonly graphs: ReadonlyArray<GraphItem> },
  shown: ReadonlyArray<ComponentItem>,
): ReadonlyArray<ApiNodeItem> {
  const nowMs = Date.now()
  const scheduleEval = evaluateTagSchedules(state.tagSchedules, nowMs)
  const computedTags = evaluateComputedTags({ ...state, nowMs })
  const computedFields = evaluateComputedFields({ ...state, nowMs })
  const tagSlugById = new Map(state.tags.map((t) => [t.id, t.slug]))
  const graphSlugById = new Map(state.graphs.map((g) => [g.id, g.slug]))
  const slugsOf = (ids: ReadonlyArray<string>) =>
    [...new Set(ids)]
      .map((id) => tagSlugById.get(id))
      .filter((s): s is string => Boolean(s))
      .sort()
  return shown.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    team: c.team,
    graphs: (c.graphIds ?? []).flatMap((id) => graphSlugById.get(id) ?? []),
    tags: slugsOf([...c.tagIds, ...(scheduleEval.activeTagIdsByComponent[c.id] ?? [])]),
    computedTags: slugsOf(computedTags.nodeTagIdsByComponent[c.id] ?? []),
    customFields: c.customFields,
    computedFields: Object.fromEntries(
      Object.entries(computedFields[c.id] ?? {}).flatMap(([key, { value }]) =>
        value === null ? [] : [[key, value] as const],
      ),
    ),
  }))
}

function publishStatusResult(
  slug: string,
  statusSlugs: ReadonlyArray<string>,
): void {
  publishMeshEvent({
    type: 'probe.updated',
    reason: `probe:${slug}:${statusSlugs.join('+') || 'cleared'}`,
    componentSlugs: [slug],
    ...(statusSlugs[0] === undefined ? {} : { tagSlug: statusSlugs[0] }),
  })
}

export const BlastMeshServiceLive = Layer.effect(
  BlastMeshService,
  Effect.gen(function* () {
    const repo = yield* BlastMeshRepo

    /** For changes, which then name the graph by id. Reads pick it in their own transaction. */
    const resolveGraph = (graphSlug?: string) =>
      Effect.gen(function* () {
        const graphs = yield* repo.listGraphs()
        try {
          return pickGraph(graphs, graphSlug)
        } catch (err) {
          return yield* err as NotFoundError
        }
      })

    /** For changes, which must not hit another graph because of a typo. */
    const requireGraph = (graphSlug: string) =>
      resolveGraph(graphSlug).pipe(
        Effect.flatMap(({ graph }) => {
          const wanted = graphSlug.trim().toLowerCase()
          return graph.slug === wanted || graph.id === wanted
            ? Effect.succeed(graph)
            : Effect.fail(new NotFoundError({ entity: 'Graph', id: graphSlug }))
        }),
      )

    const graphToChange = (graphSlug?: string) =>
      graphSlug?.trim()
        ? requireGraph(graphSlug)
        : Effect.map(resolveGraph(), ({ graph }) => graph)

    /** A node by its slug. With a graph, only a node on it. */
    const nodeTarget = (slug: string, graphSlug?: string) =>
      Effect.gen(function* () {
        return {
          slug: slug.trim().toLowerCase(),
          graphId: graphSlug?.trim() ? (yield* requireGraph(graphSlug)).id : undefined,
        }
      })

    const filterValidTagsForScope = (tagIds: ReadonlyArray<string>, scope: TagScope) =>
      Effect.gen(function* () {
        if (tagIds.length === 0) return [] as Array<string>
        const allTags = yield* repo.listTags()
        try {
          return [...assertValidTagIdsForScope(tagIds, scope, allTags)]
        } catch (err) {
          return yield* err as ValidationError
        }
      })

    const requireAdmin = (user: SessionUser | null) =>
      user?.role === 'admin'
        ? Effect.void
        : Effect.fail(
            new ForbiddenError({
              message: 'Only admins and the admin API token can do this.',
            }),
          )

    const resolveTagIds = (
      slugs: ReadonlyArray<string>,
      scope: TagScope,
    ) =>
      Effect.gen(function* () {
        const bySlug = new Map(
          (yield* repo.listTags())
            .filter((t) => t.scope === scope)
            .map((t) => [t.slug, t.id]),
        )
        const ids: Array<string> = []
        for (const slug of slugs) {
          const id = bySlug.get(slug.trim().toLowerCase())
          if (!id) {
            return yield* new ValidationError({
              message: `Unknown ${scope} tag "${slug}".`,
            })
          }
          ids.push(id)
        }
        return ids
      })

    const createDependencyInternal = (
      user: SessionUser | null,
      input: CreateDependencyInput,
      rejectDuplicateMessage?: string,
    ) =>
      Effect.gen(function* () {
        if (input.sourceId === input.targetId) {
          return yield* new ValidationError({
            message: 'A component cannot depend on itself.',
          })
        }
        const source = yield* repo.getComponentById(input.sourceId)
        const target = yield* repo.getComponentById(input.targetId)
        if (!canManageDependencies(user, source, target)) {
          return yield* new ForbiddenError({
            message: 'You do not have permission to link these components.',
          })
        }
        const validTagIds = yield* filterValidTagsForScope(input.tagIds, 'dependency')
        const created = yield* repo.createDependency({
          ...input,
          impactDescription: input.impactDescription.trim(),
          tagIds: validTagIds,
          ...(rejectDuplicateMessage ? { rejectDuplicateMessage } : {}),
        })
        publishMeshEvent({
          type: 'mesh.updated',
          reason: `dep:created:${source.slug}:${target.slug}`,
          componentSlugs: [source.slug, target.slug],
        })
        return created
      })

    /** Whether the component has the tags of its failing jobs, and no other tag of a job. */
    const hasJobTags = (component: ComponentItem, tags: ReadonlyArray<TagItem>) => {
      const jobs = listJobs(component)
      const wanted = new Set(jobs.filter(isJobFailing).map((job) => jobTagSlug(job, tags)))
      const possible = new Set([
        ...Object.keys(JOB_TAGS),
        ...jobs.map((job) => jobTagSlug(job, tags)),
        ...jobs.map((job) => jobTagSlug({ ...job, status: 'fail' }, tags)),
      ])
      return tags
        .filter((t) => t.scope === 'node' && possible.has(t.slug))
        .every((t) => component.tagIds.includes(t.id) === wanted.has(t.slug))
    }

    const service: BlastMeshServiceShape = {
      listGraphs: () => repo.listGraphs(),

      createGraph: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can create graphs.',
            })
          }
          const name = input.name.trim()
          const slug = input.slug.trim().toLowerCase()
          if (!name) {
            return yield* new ValidationError({
              message: 'Graph name is required.',
            })
          }
          if (!/^[a-z0-9-]+$/.test(slug)) {
            return yield* new ValidationError({
              message:
                'Graph slug must use lowercase letters, digits, and hyphens.',
            })
          }
          const created = yield* repo.createGraph({
            name,
            slug,
            description: input.description.trim(),
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:created:${created.slug}`,
          })
          return created
        }),

      updateGraph: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can edit graphs.',
            })
          }
          if (input.name !== undefined && !input.name.trim()) {
            return yield* new ValidationError({
              message: 'Graph name cannot be empty.',
            })
          }
          const updated = yield* repo.updateGraph({
            ...input,
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.description !== undefined
              ? { description: input.description.trim() }
              : {}),
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:updated:${updated.slug}`,
          })
          return updated
        }),

      deleteGraph: (user, { id, deleteOwnComponents }) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can delete graphs.',
            })
          }
          // Like deleting a node by itself.
          if (deleteOwnComponents) yield* requireAdmin(user)
          yield* repo.deleteGraph(id, { deleteOwnComponents })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:deleted:${id}`,
          })
        }),

      addToGraph: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can add components to a graph.',
            })
          }
          yield* repo.addToGraph(input)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:added:${input.graphId}:${input.componentId}`,
          })
        }),

      removeFromGraph: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can remove components from a graph.',
            })
          }
          yield* repo.removeFromGraph(input)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:removed:${input.graphId}:${input.componentId}`,
          })
        }),

      saveComponentPositions: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can save node layout positions.',
            })
          }
          const graphId = input.graphId ?? DEFAULT_GRAPH_ID
          yield* repo.saveComponentPositions({
            graphId,
            positions: input.positions,
            clearAll: input.clearAll,
            layoutMode: input.layoutMode,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `layout:updated:${graphId}`,
          })
        }),

      getMeshSnapshot: (user, graphSlug, nowMs = Date.now()) =>
        Effect.gen(function* () {
          const { graph, graphs, tags, customFields, subscriptions, ...mesh } =
            yield* repo.getGraphState(graphSlug, user?.sub)

          const components = mesh.components.filter((c) => isOnGraph(c, graph.id))
          const shown = new Set(components.map((c) => c.id))
          const downTags = parseDownTags(process.env['ALERT_DOWN_TAGS'])
          const downComponentIds = findActiveDownComponentIds(
            { ...mesh, tags },
            downTags,
            nowMs,
          )
          const propagation = computeImpactPropagation({
            ...mesh,
            downComponentIds,
            monitoredComponentIds: subscriptions.map((s) => s.componentId),
          })
          const eventsFromOutside = new Set(
            components.flatMap((c) =>
              (propagation.components[c.id]?.propagatedImpacts ?? []).flatMap((i) =>
                i.source.kind === 'event' ? [i.source.event.id] : [],
              ),
            ),
          )

          return {
            mesh,
            graph,
            graphs,
            tags,
            customFields,
            components,
            dependencies: mesh.dependencies.filter(
              (d) => shown.has(d.sourceId) && shown.has(d.targetId),
            ),
            events: mesh.events.filter(
              (e) => shown.has(e.componentId) || eventsFromOutside.has(e.id),
            ),
            tagSchedules: mesh.tagSchedules.filter((s) => shown.has(s.componentId)),
            tagScheduleEval: evaluateTagSchedules(mesh.tagSchedules, nowMs),
            subscriptions,
            downComponentIds,
            propagation: {
              ...propagation,
              impactedMonitoredIds: propagation.impactedMonitoredIds.filter((id) => shown.has(id)),
            },
            computedFields: evaluateComputedFields({ ...mesh, tags, customFields, nowMs }),
            computedTags: evaluateComputedTags({ ...mesh, tags, nowMs }),
          }
        }),

      createTag: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can define tags.',
            })
          }
          const name = input.name.trim()
          const slug = input.slug.trim().toLowerCase()
          if (!name) {
            return yield* new ValidationError({
              message: 'Tag name is required.',
            })
          }
          if (!TAG_SLUG_RE.test(slug)) {
            return yield* new ValidationError({
              message:
                'Tag slug must use lowercase letters, digits, hyphens, and optional dot-separated prefixes (e.g. probe.status.up).',
            })
          }
          yield* validateTagStyle(input.color, input.lineWidth)
          const created = yield* repo.createTag({
            ...input,
            name,
            slug,
            description: input.description.trim(),
            color: input.color ? input.color.trim().toLowerCase() : null,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `tag:created:${created.slug}`,
            tagSlug: created.slug,
          })
          return created
        }),

      updateTag: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can edit tag styles.',
            })
          }
          const name = input.name.trim()
          if (!name) {
            return yield* new ValidationError({
              message: 'Tag name is required.',
            })
          }
          yield* validateTagStyle(input.color, input.lineWidth)
          const updated = yield* repo.updateTag({
            ...input,
            name,
            description: input.description.trim(),
            color: input.color ? input.color.trim().toLowerCase() : null,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `tag:updated:${updated.slug}`,
            tagSlug: updated.slug,
          })
          return updated
        }),

      deleteTag: (user, id) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can delete tags.',
            })
          }
          yield* repo.deleteTag(id)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `tag:deleted:${id}`,
          })
        }),

      createCustomField: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can define custom fields.',
            })
          }
          const label = input.label.trim()
          const key = input.key.trim().toLowerCase()
          if (!label) {
            return yield* new ValidationError({
              message: 'Field label is required.',
            })
          }
          if (!isValidCustomFieldKey(key)) {
            return yield* new ValidationError({
              message:
                'Field key must use lowercase letters, digits, underscores, and optional dot-separated prefixes (e.g. probe.http.url).',
            })
          }
          const options = input.options
            .map((o) => o.trim())
            .filter((o) => o.length > 0)
          if (input.fieldType === 'select' && options.length === 0) {
            return yield* new ValidationError({
              message: 'Select fields require at least one option.',
            })
          }
          if (input.computedRule && input.scope !== 'node') {
            return yield* new ValidationError({
              message: 'Computed graph rules are supported on node custom fields.',
            })
          }
          if (
            input.computedRule &&
            (input.computedRule.maxDistance < 0 ||
              input.computedRule.maxDistance > 20)
          ) {
            return yield* new ValidationError({
              message: 'Max distance must be between 0 and 20.',
            })
          }
          const created = yield* repo.createCustomField({
            ...input,
            key,
            label,
            options,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `field:created:${created.key}`,
          })
          return created
        }),

      updateCustomField: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can update custom fields.',
            })
          }
          if (input.label !== undefined && !input.label.trim()) {
            return yield* new ValidationError({
              message: 'Field label cannot be empty.',
            })
          }
          const updated = yield* repo.updateCustomField({
            ...input,
            ...(input.label !== undefined ? { label: input.label.trim() } : {}),
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `field:updated:${updated.key}`,
          })
          return updated
        }),

      deleteCustomField: (user, id) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can delete custom fields.',
            })
          }
          yield* repo.deleteCustomField(id)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `field:deleted:${id}`,
          })
        }),

      createComponent: (user, input) =>
        Effect.gen(function* () {
          if (!canCreateComponent(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can register components.',
            })
          }
          const slug = input.slug.trim().toLowerCase()
          if (!/^[a-z0-9-]+$/.test(slug)) {
            return yield* new ValidationError({
              message: 'Slug must use lowercase letters, digits, and hyphens.',
            })
          }
          if (!input.name.trim() || !input.team.trim()) {
            return yield* new ValidationError({
              message: 'Component name and team are required.',
            })
          }
          const targetGraphId = input.graphId ?? DEFAULT_GRAPH_ID
          const validTagIds = yield* filterValidTagsForScope(input.tagIds, 'node')
          const created = yield* repo.createComponent(
            {
              ...input,
              graphId: targetGraphId,
              slug,
              name: input.name.trim(),
              team: input.team.trim(),
              description: input.description.trim(),
              tagIds: validTagIds,
            },
            user?.name ?? 'system',
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:created:${created.slug}`,
            componentSlugs: [created.slug],
          })
          return created
        }),

      deleteComponent: (user, target) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const deleted = yield* repo.deleteComponent(target)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:deleted:${deleted.slug}`,
            componentSlugs: [deleted.slug],
          })
          return deleted
        }),

      setComponentTags: (user, input) =>
        Effect.gen(function* () {
          const { component } = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component, tags }) => {
              if (!canManageComponent(user, component)) {
                throw new ForbiddenError({
                  message:
                    'Only admins or the owning team can edit tags on this component.',
                })
              }
              return {
                tagIds: assertValidTagIdsForScope(input.tagIds, 'node', tags),
                history: { actor: user?.name ?? 'system' },
              }
            },
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:tags:${component.slug}`,
            componentSlugs: [component.slug],
          })
          return component.tagIds
        }),

      setComponentCustomFields: (user, input) =>
        Effect.gen(function* () {
          const { component } = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component }) => {
              if (!canManageComponent(user, component)) {
                throw new ForbiddenError({
                  message:
                    'Only admins or the owning team can edit custom fields on this component.',
                })
              }
              return {
                customFields: mergeCustomFields(
                  component.customFields,
                  input.customFields,
                ),
                history: { actor: user?.name ?? 'system' },
              }
            },
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:fields:${component.slug}`,
            componentSlugs: [component.slug],
          })
          return component.customFields
        }),

      createDependency: (user, input) => createDependencyInternal(user, input),

      updateDependency: (user, input) =>
        Effect.gen(function* () {
          const dep = yield* repo.getDependencyById(input.id)
          const source = yield* repo.getComponentById(dep.sourceId)
          const target = yield* repo.getComponentById(dep.targetId)
          if (!canManageDependencies(user, source, target)) {
            return yield* new ForbiddenError({
              message:
                'You do not have permission to edit this dependency.',
            })
          }
          const updated = yield* repo.updateDependency({
            id: input.id,
            impact: input.impact,
            impactDescription: input.impactDescription.trim(),
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:updated:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })
          return updated
        }),

      deleteDependency: (user, id) =>
        Effect.gen(function* () {
          const dep = yield* repo.getDependencyById(id)
          const source = yield* repo.getComponentById(dep.sourceId)
          const target = yield* repo.getComponentById(dep.targetId)
          if (!canManageDependencies(user, source, target)) {
            return yield* new ForbiddenError({
              message:
                'You do not have permission to delete this dependency.',
            })
          }
          yield* repo.deleteDependency(id)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:deleted:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })
        }),

      setDependencyTags: (user, input) =>
        Effect.gen(function* () {
          const { dependency, source, target } = yield* repo.changeDependency(
            input.dependencyId,
            ({ source, target, tags }) => {
              if (!canManageDependencies(user, source, target)) {
                throw new ForbiddenError({
                  message:
                    'You do not have permission to edit tags on this dependency.',
                })
              }
              return {
                tagIds: assertValidTagIdsForScope(input.tagIds, 'dependency', tags),
              }
            },
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:tags:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })
          return dependency.tagIds
        }),

      setDependencyCustomFields: (user, input) =>
        Effect.gen(function* () {
          const { dependency, source, target } = yield* repo.changeDependency(
            input.dependencyId,
            ({ dependency, source, target }) => {
              if (!canManageDependencies(user, source, target)) {
                throw new ForbiddenError({
                  message:
                    'You do not have permission to edit custom fields on this dependency.',
                })
              }
              return {
                customFields: mergeCustomFields(
                  dependency.customFields,
                  input.customFields,
                ),
              }
            },
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:fields:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })
          return dependency.customFields
        }),

      createEvent: (user, input) =>
        Effect.gen(function* () {
          const component = yield* repo.getComponentById(input.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can report or schedule events on this component.',
            })
          }
          if (!input.title.trim()) {
            return yield* new ValidationError({
              message: 'Event title is required.',
            })
          }
          const created = yield* repo.createEvent(
            {
              ...input,
              title: input.title.trim(),
              description: input.description.trim(),
            },
            user?.name ?? 'unknown',
          )
          publishMeshEvent({
            type: 'event.updated',
            reason: `event:created:${component.slug}`,
            componentSlugs: [component.slug],
          })
          return created
        }),

      updateEventStatus: (user, input) =>
        Effect.gen(function* () {
          const existing = yield* repo.getEventById(input.eventId)
          const component = yield* repo.getComponentById(existing.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can update this event.',
            })
          }
          const updated = yield* repo.updateEventStatus(
            input.eventId,
            input.status,
          )
          publishMeshEvent({
            type: 'event.updated',
            reason: `event:status:${component.slug}:${input.status}`,
            componentSlugs: [component.slug],
          })
          return updated
        }),

      createTagSchedule: (user, input) =>
        Effect.gen(function* () {
          const component = yield* repo.getComponentById(input.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can schedule tags on this component.',
            })
          }
          const tag = yield* repo.getTagById(input.tagId)
          if (tag.scope !== 'node' || tag.computedRule !== null) {
            return yield* new ValidationError({
              message:
                'Only manual node tags can be scheduled for a time window.',
            })
          }
          const title = input.title.trim()
          if (!title) {
            return yield* new ValidationError({
              message: 'Schedule title is required.',
            })
          }
          const startMs = Date.parse(input.startsAt)
          const endMs = Date.parse(input.endsAt)
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
            return yield* new ValidationError({
              message: 'Start and end timestamps must be valid ISO dates.',
            })
          }
          if (endMs <= startMs) {
            return yield* new ValidationError({
              message: 'End time must be after start time.',
            })
          }
          const created = yield* repo.createTagSchedule(
            {
              ...input,
              title,
              description: input.description.trim(),
              startsAt: new Date(startMs).toISOString(),
              endsAt: new Date(endMs).toISOString(),
              externalRef: input.externalRef?.trim() || null,
            },
            user?.name ?? 'unknown',
          )
          publishMeshEvent({
            type: 'schedule.transition',
            reason: `schedule:created:${component.slug}:${tag.slug}`,
            componentSlugs: [component.slug],
            tagSlug: tag.slug,
            scheduleId: created.id,
          })
          return created
        }),

      updateTagSchedule: (user, input) =>
        Effect.gen(function* () {
          const existing = yield* repo.getTagScheduleById(input.id)
          const component = yield* repo.getComponentById(existing.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can edit this tag schedule.',
            })
          }
          const tag = yield* repo.getTagById(input.tagId)
          if (tag.scope !== 'node' || tag.computedRule !== null) {
            return yield* new ValidationError({
              message:
                'Only manual node tags can be scheduled for a time window.',
            })
          }
          const title = input.title.trim()
          if (!title) {
            return yield* new ValidationError({
              message: 'Schedule title is required.',
            })
          }
          const startMs = Date.parse(input.startsAt)
          const endMs = Date.parse(input.endsAt)
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
            return yield* new ValidationError({
              message: 'Start and end timestamps must be valid ISO dates.',
            })
          }
          if (endMs <= startMs) {
            return yield* new ValidationError({
              message: 'End time must be after start time.',
            })
          }
          const updated = yield* repo.updateTagSchedule({
            ...input,
            title,
            description: input.description.trim(),
            startsAt: new Date(startMs).toISOString(),
            endsAt: new Date(endMs).toISOString(),
            externalRef: input.externalRef?.trim() || null,
          })
          publishMeshEvent({
            type: 'schedule.transition',
            reason: `schedule:updated:${component.slug}:${tag.slug}`,
            componentSlugs: [component.slug],
            tagSlug: tag.slug,
            scheduleId: updated.id,
          })
          return updated
        }),

      deleteTagSchedule: (user, id) =>
        Effect.gen(function* () {
          const existing = yield* repo.getTagScheduleById(id)
          const component = yield* repo.getComponentById(existing.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can delete this tag schedule.',
            })
          }
          yield* repo.deleteTagSchedule(id)
          publishMeshEvent({
            type: 'schedule.transition',
            reason: `schedule:deleted:${component.slug}`,
            componentSlugs: [component.slug],
            scheduleId: id,
          })
        }),

      toggleSubscription: (user, input) =>
        Effect.gen(function* () {
          if (!canManageSubscriptions(user) || !user) {
            return yield* new ForbiddenError({
              message: 'Sign in to monitor components.',
            })
          }
          yield* repo.getComponentById(input.componentId)
          if (!input.monitored) {
            yield* repo.deleteSubscription(user.sub, input.componentId)
            return { monitored: false }
          }
          yield* repo.upsertSubscription({
            userSub: user.sub,
            componentId: input.componentId,
            notifyPlanned: input.notifyPlanned,
            notifyUnplanned: input.notifyUnplanned,
          })
          return { monitored: true }
        }),

      exportGraph: (options) =>
        Effect.gen(function* () {
          const { graph, ...state } = yield* repo.getGraphState(options?.graphSlug)
          return buildGraphExport({
            ...state,
            components: state.components.filter((c) => isOnGraph(c, graph.id)),
            includeEvents: options?.includeEvents ?? true,
          })
        }),

      importGraph: (user, input) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message:
                'Only admins and component owners can import graph JSON.',
            })
          }
          const result = parseAndValidateGraphJson(input.json)
          if (!result.ok) {
            return yield* new ValidationError({
              message: result.errors.join(' '),
            })
          }
          const graph = yield* graphToChange(input.graphId)
          const summary = yield* repo.replaceGraph(
            result.graph,
            user?.name ?? 'json-import',
            graph.id,
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:imported:${graph.slug}`,
          })
          return summary
        }),

      listNodesForApi: (graphSlug) =>
        Effect.gen(function* () {
          if (graphSlug?.trim()) yield* requireGraph(graphSlug)
          const { graph, ...state } = yield* repo.getGraphState(graphSlug)
          return toApiNodes(
            state,
            graphSlug?.trim()
              ? state.components.filter((c) => isOnGraph(c, graph.id))
              : state.components,
          )
        }),

      getNodeForApi: (slug, graphSlug) =>
        Effect.gen(function* () {
          const target = yield* nodeTarget(slug, graphSlug)
          const state = yield* repo.getGraphState(graphSlug)
          const component = state.components.find(
            (c) =>
              c.slug === target.slug &&
              (target.graphId === undefined || isOnGraph(c, target.graphId)),
          )
          if (!component) {
            return yield* new NotFoundError({ entity: 'Component', id: target.slug })
          }
          return toApiNodes(state, [component])[0]!
        }),

      patchNodeMeta: (user, input) =>
        Effect.gen(function* () {
          const target = yield* nodeTarget(input.slug, input.graphSlug)
          const { component: updated, mesh } = yield* repo.changeComponent(
            target,
            ({ component, tags }) => {
              if (!canManageComponent(user, component)) {
                throw new ForbiddenError({
                  message:
                    'Valid API token or owner/admin session is required to update node metadata.',
                })
              }

              const nodeTagBySlug = new Map(
                tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
              )
              let createMuted = false

              const resolveManualTag = (rawSlug: string): string | null => {
                const s = rawSlug.trim().toLowerCase()
                const tag = nodeTagBySlug.get(s)
                if (!tag) {
                  if (s === ALERTS_MUTED_TAG) {
                    createMuted = true
                    return null
                  }
                  throw new ValidationError({
                    message: `Unknown node tag "${s}".`,
                  })
                }
                if (tag.computedRule !== null) {
                  throw new ValidationError({
                    message: `Tag "${s}" is computed and cannot be manually assigned.`,
                  })
                }
                return tag.id
              }

              let nextTagIds = [...component.tagIds]
              let tagsTouched = false

              if (input.tags !== null) {
                tagsTouched = true
                const resolved: Array<string> = []
                for (const s of input.tags) {
                  const id = resolveManualTag(s)
                  if (id !== null) resolved.push(id)
                }
                nextTagIds = Array.from(new Set(resolved))
              }
              if (input.addTags !== null && input.addTags.length > 0) {
                tagsTouched = true
                for (const s of input.addTags) {
                  const id = resolveManualTag(s)
                  if (id !== null && !nextTagIds.includes(id)) nextTagIds.push(id)
                }
              }
              if (input.removeTags !== null && input.removeTags.length > 0) {
                tagsTouched = true
                const removeSlugs = new Set(
                  input.removeTags.map((s) => s.trim().toLowerCase()),
                )
                if (removeSlugs.has(ALERTS_MUTED_TAG)) createMuted = false
                const toRemove = new Set(
                  input.removeTags
                    .map((s) => nodeTagBySlug.get(s.trim().toLowerCase())?.id)
                    .filter((id): id is string => Boolean(id)),
                )
                nextTagIds = nextTagIds.filter((id) => !toRemove.has(id))
              }

              const nextFields =
                input.customFields !== null
                  ? mergeCustomFields(component.customFields, input.customFields)
                  : undefined

              return {
                ...(createMuted ? { newTags: [MUTED_TAG_INPUT] } : {}),
                ...(tagsTouched ? { tagIds: nextTagIds } : {}),
                ...(nextFields !== undefined ? { customFields: nextFields } : {}),
                history: { actor: user?.name ?? 'api' },
              }
            },
            { includeMesh: true },
          )

          publishMeshEvent({
            type: 'mesh.updated',
            reason: `node:patched:${updated.slug}`,
            componentSlugs: [updated.slug],
          })
          const graphs = yield* repo.listGraphs()
          return toApiNodes(
            { ...mesh, graphs },
            mesh.components.filter((c) => c.id === updated.id),
          )[0]!
        }),

      listEdgesForApi: (graphSlug) =>
        Effect.gen(function* () {
          if (graphSlug?.trim()) yield* requireGraph(graphSlug)
          const { graph, ...state } = yield* repo.getGraphState(graphSlug)
          const { tags } = state
          const components = graphSlug?.trim()
            ? state.components.filter((c) => isOnGraph(c, graph.id))
            : state.components
          const computedTags = evaluateComputedTags(state)
          const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
          const compSlugById = new Map(components.map((c) => [c.id, c.slug]))

          return state.dependencies
            .filter((d) => compSlugById.has(d.sourceId) && compSlugById.has(d.targetId))
            .map((d) => ({
              id: d.id,
              source: compSlugById.get(d.sourceId) ?? d.sourceId,
              target: compSlugById.get(d.targetId) ?? d.targetId,
              impact: d.impact,
              // @deprecated since 0.4.0, remove in 0.6.0: use impact
              type: impactToLegacyType(d.impact),
              impactDescription: d.impactDescription,
              tags: d.tagIds
                .map((id) => tagSlugById.get(id))
                .filter((s): s is string => Boolean(s))
                .sort(),
              computedTags: (computedTags.depTagIdsByDependency[d.id] ?? [])
                .map((id) => tagSlugById.get(id))
                .filter((s): s is string => Boolean(s))
                .sort(),
              customFields: d.customFields,
            }))
            .sort((a, b) =>
              a.source !== b.source
                ? a.source.localeCompare(b.source)
                : a.target.localeCompare(b.target),
            )
        }),

      patchEdgeMeta: (user, input) =>
        Effect.gen(function* () {
          const { dependency, source, target, mesh } =
            yield* repo.changeDependency(
              input.id,
              ({ dependency: dep, source, target, tags: allTags }) => {
                if (!canManageDependencies(user, source, target)) {
                  throw new ForbiddenError({
                    message:
                      'Valid API token or owner/admin session is required to update edge metadata.',
                  })
                }

                const depTagBySlug = new Map(
                  allTags
                    .filter((t) => t.scope === 'dependency')
                    .map((t) => [t.slug, t]),
                )

                const resolveManualDepTagId = (rawSlug: string): string => {
                  const s = rawSlug.trim().toLowerCase()
                  const tag = depTagBySlug.get(s)
                  if (!tag) {
                    throw new ValidationError({
                      message: `Unknown dependency tag "${s}".`,
                    })
                  }
                  if (tag.computedRule !== null) {
                    throw new ValidationError({
                      message: `Tag "${s}" is computed and cannot be manually assigned.`,
                    })
                  }
                  return tag.id
                }

                let nextTagIds = [...dep.tagIds]
                let tagsTouched = false

                if (input.tags !== null) {
                  tagsTouched = true
                  nextTagIds = Array.from(
                    new Set(input.tags.map(resolveManualDepTagId)),
                  )
                }
                if (input.addTags !== null && input.addTags.length > 0) {
                  tagsTouched = true
                  for (const s of input.addTags) {
                    const id = resolveManualDepTagId(s)
                    if (!nextTagIds.includes(id)) nextTagIds.push(id)
                  }
                }
                if (input.removeTags !== null && input.removeTags.length > 0) {
                  tagsTouched = true
                  const toRemove = new Set(
                    input.removeTags
                      .map((s) => depTagBySlug.get(s.trim().toLowerCase())?.id)
                      .filter((id): id is string => Boolean(id)),
                  )
                  nextTagIds = nextTagIds.filter((id) => !toRemove.has(id))
                }

                const nextFields =
                  input.customFields !== null
                    ? mergeCustomFields(dep.customFields, input.customFields)
                    : undefined

                return {
                  ...(input.impact !== undefined ? { impact: input.impact } : {}),
                  ...(tagsTouched ? { tagIds: nextTagIds } : {}),
                  ...(nextFields !== undefined ? { customFields: nextFields } : {}),
                }
              },
              { includeMesh: true },
            )

          const computedTags = evaluateComputedTags(mesh)
          const tagSlugById = new Map(mesh.tags.map((t) => [t.id, t.slug]))

          publishMeshEvent({
            type: 'mesh.updated',
            reason: `edge:patched:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })

          return {
            id: dependency.id,
            source: source.slug,
            target: target.slug,
            impact: dependency.impact,
            // @deprecated since 0.4.0, remove in 0.6.0: use impact
            type: impactToLegacyType(dependency.impact),
            impactDescription: dependency.impactDescription,
            tags: dependency.tagIds
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            computedTags: (computedTags.depTagIdsByDependency[dependency.id] ?? [])
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            customFields: dependency.customFields,
          }
        }),

      applyNodeProbeStatus: (user, input) =>
        Effect.gen(function* () {
          const target = yield* nodeTarget(input.slug, input.graphSlug)
          const { slug } = target
          let statusSlugs: ReadonlyArray<string>
          try {
            statusSlugs = normalizeAndValidateStatusSlugs([input.statusTag])
          } catch (err) {
            return yield* err as ValidationError
          }
          const { autoCreateTag } = input
          const changed = yield* repo.changeComponent(
            target,
            ({ component, tags }) => {
              if (getCheckinMaxAgeMinutes(component) !== null) {
                throw new ConflictError({
                  message: `"${slug}" reports through check-ins, so probe results are ignored.`,
                })
              }
              return {
                ...buildStatusEdit(user, component, tags, {
                  statusTags: statusSlugs,
                  managedTags: input.managedTags,
                  autoCreateTag: autoCreateTag && (() => autoCreateTag),
                  customFields: input.customFields,
                }),
                check: {
                  values: Object.entries(input.customFields ?? {})
                    .filter(([key]) => isLatencyKey(key))
                    .map(([key, v]) => [key, typeof v === 'number' ? v : null] as const),
                  statusSlugs,
                },
              }
            },
          )
          const result = toProbeStatusResult(changed)
          publishStatusResult(result.slug, changed.edit.statusSlugs)
          return result
        }),

      recordCheckin: (input) =>
        Effect.gen(function* () {
          const target = yield* nodeTarget(input.slug, input.graphSlug)
          const { slug } = target
          const resultFields = {
            last_at: new Date().toISOString(),
            last_status: input.status,
            message: input.message?.trim().slice(0, 500) || null,
            duration_seconds: input.durationSeconds ?? null,
          }
          if (input.job !== undefined) {
            const jobId = input.job.trim().toLowerCase()
            const changedFields = {
              ...resultFields,
              last_tag: input.tag?.trim().toLowerCase() || null,
              expected_since: null,
            }
            const fields = Object.fromEntries(
              Object.entries(changedFields).map(([leaf, v]) => [jobField(jobId, leaf), v]),
            )
            const changed = yield* repo.changeComponent(
              target,
              ({ component, tags }) => {
                if (!listJobs(component).some((j) => j.id === jobId)) {
                  throw new NotFoundError({
                    entity: 'Job',
                    id: `${slug}#${jobId}`,
                  })
                }
                return buildJobsEdit(component, tags, fields)
              },
            )
            const res = toProbeStatusResult(changed)
            publishStatusResult(res.slug, changed.edit.statusSlugs)
            return res
          }

          const up = input.status === 'ok'
          const statusSlug = up ? STATUS_TAG_UP : STATUS_TAG_DOWN
          const customFields = Object.fromEntries(
            Object.entries(resultFields).map(([leaf, v]) => [`checkin.${leaf}`, v]),
          )
          const changed = yield* repo.changeComponent(
            target,
            ({ component, tags }) => {
              // Also keeps the narrow check-in token away from probed components.
              if (getCheckinMaxAgeMinutes(component) === null) {
                throw new ConflictError({
                  message: `"${slug}" does not expect check-ins. Set its custom field checkin.max_age_minutes first.`,
                })
              }
              return {
                ...buildStatusEdit(CHECKIN_ACTOR, component, tags, {
                  statusTags: [statusSlug],
                  managedTags: [STATUS_TAG_UP, STATUS_TAG_DOWN],
                  autoCreateTag: () =>
                    up ? STATUS_TAG_UP_STYLE : STATUS_TAG_DOWN_STYLE,
                  customFields,
                }),
                check: { values: [], statusSlugs: [statusSlug] },
              }
            },
          )
          const res = toProbeStatusResult(changed)
          publishStatusResult(res.slug, changed.edit.statusSlugs)
          return res
        }),

      markOverdueCheckins: (nowMs) =>
        Effect.gen(function* () {
          const marked: Array<string> = []
          // Most rounds find nothing, so the lists decide whether a change is worth trying.
          // The change decides again, because a check-in may have arrived since.
          const isDue = (job: ComponentJob) =>
            !isJobFailing(job) &&
            ((job.lastAt === null && job.expectedSince === null) || isJobOverdue(job, nowMs))
          const isLate = (c: ComponentItem) => {
            const status = c.customFields['checkin.last_status']
            // A failed job is down already; keep its own message.
            return status !== 'overdue' && status !== 'fail' && isCheckinOverdue(c, nowMs)
          }
          // A component can be deleted between the list and the change.
          const ignoreMissing = <A>(
            effect: Effect.Effect<A | null, DomainError>,
          ) =>
            effect.pipe(
              Effect.catchTag('NotFoundError', () => Effect.succeed(null)),
            )

          const components = yield* repo.listComponents()
          let tags = yield* repo.listTags()
          const missing = Object.entries(JOB_TAGS).filter(
            ([slug]) => !tags.some((t) => t.scope === 'node' && t.slug === slug),
          )
          // There from the start, so that their levels can be set before the first failure.
          if (missing.length > 0 && components.some((c) => listJobs(c).length > 0)) {
            for (const [slug, template] of missing) {
              yield* repo.ensureTag({
                scope: 'node',
                slug,
                ...template,
                animationType: null,
                computedRule: null,
              })
            }
            tags = yield* repo.listTags()
          }
          for (const component of components) {
            const due = listJobs(component).filter(isDue)
            for (const { id } of due) {
              const outcome = yield* ignoreMissing(
                repo.changeComponent(
                  { id: component.id },
                  ({ component: current, tags: currentTags }) => {
                    const job = listJobs(current).find((j) => j.id === id)
                    if (!job || !isDue(job)) return null
                    if (job.lastAt === null && job.expectedSince === null) {
                      return {
                        customFields: {
                          ...current.customFields,
                          [jobField(id, 'expected_since')]: new Date(nowMs).toISOString(),
                        },
                        marked: false as const,
                        statusSlugs: [] as ReadonlyArray<string>,
                      }
                    }
                    const limit = formatMinutesCompact(Math.round(job.maxAgeMinutes))
                    return {
                      ...buildJobsEdit(current, currentTags, {
                        [jobField(id, 'last_status')]: 'overdue',
                        [jobField(id, 'message')]:
                          job.lastAt === null
                            ? `never checked in (expected within ${limit})`
                            : `no check-in within ${limit}`,
                      }),
                      marked: true as const,
                    }
                  },
                ),
              )
              if (outcome?.edit.marked) {
                publishStatusResult(outcome.component.slug, outcome.edit.statusSlugs)
                marked.push(`${component.slug}#${id}`)
              }
            }
            // The tag of a job, or the tags in use, may have changed since its last report.
            if (
              listJobs(component).length > 0 &&
              (due.length > 0 || !hasJobTags(component, tags))
            ) {
              const synced = yield* ignoreMissing(
                repo.changeComponent(
                  { id: component.id },
                  ({ component: current, tags: currentTags }) => {
                    if (
                      listJobs(current).length === 0 ||
                      hasJobTags(current, currentTags)
                    ) {
                      return null
                    }
                    return buildJobsEdit(current, currentTags, {})
                  },
                ),
              )
              if (synced) {
                publishStatusResult(synced.component.slug, synced.edit.statusSlugs)
              }
            }
            if (isLate(component)) {
              const overdueRes = yield* ignoreMissing(
                repo.changeComponent(
                  { id: component.id },
                  ({ component: current, tags: currentTags }) => {
                    if (!isLate(current)) return null
                    const last = current.customFields['checkin.last_at']
                    const limit = formatMinutesCompact(
                      Math.round(getCheckinMaxAgeMinutes(current)!),
                    )
                    return buildStatusEdit(CHECKIN_ACTOR, current, currentTags, {
                      statusTags: [STATUS_TAG_DOWN],
                      managedTags: [STATUS_TAG_UP, STATUS_TAG_DOWN],
                      autoCreateTag: () => STATUS_TAG_DOWN_STYLE,
                      customFields: {
                        'checkin.last_status': 'overdue',
                        'checkin.message':
                          last === undefined
                            ? `never checked in (expected within ${limit})`
                            : `no check-in within ${limit}`,
                      },
                    })
                  },
                ),
              )
              if (overdueRes) {
                publishStatusResult(overdueRes.component.slug, overdueRes.edit.statusSlugs)
                marked.push(overdueRes.component.slug)
              }
            }
          }
          return marked
        }),

      createNodeForApi: (user, input) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const graph = yield* graphToChange(input.graphSlug)
          const tagIds = yield* resolveTagIds(input.tags, 'node')
          for (const key of Object.keys(input.customFields)) {
            if (!isValidCustomFieldKey(key)) {
              return yield* new ValidationError({
                message: `Invalid custom field key "${key}".`,
              })
            }
          }
          const created = yield* service.createComponent(user, {
            graphId: graph.id,
            slug: input.slug,
            name: input.name,
            team: input.team,
            ownerGroup: null,
            description: input.description,
            tier: input.tier,
            tagIds,
            customFields: input.customFields,
          })
          const node = yield* service.getNodeForApi(created.slug)
          // Deleted again before it could be read back.
          if (node.id !== created.id) {
            return yield* new NotFoundError({ entity: 'Component', id: created.slug })
          }
          return node
        }),

      deleteNode: (user, slug, graphSlug) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const target = yield* nodeTarget(slug, graphSlug)
          return { deleted: (yield* service.deleteComponent(user, target)).slug }
        }),

      setNodeOnGraph: (user, { slug, graphSlug, shown }) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const graph = yield* requireGraph(graphSlug)
          const node = yield* service.getNodeForApi(slug)
          const change = { componentId: node.id, graphId: graph.id }
          yield* shown ? service.addToGraph(user, change) : service.removeFromGraph(user, change)
          const { graphs } = yield* service.getNodeForApi(slug)
          return { slug: node.slug, graphs }
        }),

      createEdgeForApi: (user, input) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const customFields = input.customFields ?? {}
          for (const key of Object.keys(customFields)) {
            if (!isValidCustomFieldKey(key)) {
              return yield* new ValidationError({
                message: `Invalid custom field key "${key}".`,
              })
            }
          }
          const graphId = input.graphSlug?.trim()
            ? (yield* requireGraph(input.graphSlug)).id
            : undefined
          const components = (yield* repo.listComponents()).filter(
            (c) => graphId === undefined || isOnGraph(c, graphId),
          )
          const find = (raw: string) => {
            const slug = raw.trim().toLowerCase()
            const found = components.find((c) => c.slug === slug)
            return found
              ? Effect.succeed(found)
              : Effect.fail(new NotFoundError({ entity: 'Component', id: slug }))
          }
          const source = yield* find(input.source)
          const target = yield* find(input.target)
          const created = yield* createDependencyInternal(
            user,
            {
              sourceId: source.id,
              targetId: target.id,
              impact: input.impact,
              impactDescription: input.impactDescription,
              tagIds: yield* resolveTagIds(input.tags, 'dependency'),
              customFields,
            },
            `Edge ${source.slug} -> ${target.slug} already exists.`,
          )
          const edge = (yield* service.listEdgesForApi()).find(
            (e) => e.id === created.id,
          )
          // Deleted again before it could be read back.
          if (!edge) return yield* new NotFoundError({ entity: 'Dependency', id: created.id })
          return edge
        }),

      setAlertsMuted: (user, input) =>
        Effect.gen(function* () {
          const { component } = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component, tags }) => {
              if (!canManageComponent(user, component)) {
                throw new ForbiddenError({
                  message:
                    'Only admins or the owning team can edit tags on this component.',
                })
              }
              const existing = tags.find(
                (t) => t.scope === 'node' && t.slug === ALERTS_MUTED_TAG,
              )
              const otherTagIds = component.tagIds.filter((id) => id !== existing?.id)
              return {
                ...(input.muted && !existing
                  ? { newTags: [MUTED_TAG_INPUT] }
                  : {}),
                tagIds: assertValidTagIdsForScope(
                  input.muted && existing ? [...otherTagIds, existing.id] : otherTagIds,
                  'node',
                  tags,
                ),
                history: { actor: user?.name ?? 'system' },
              }
            },
          )
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:tags:${component.slug}`,
            componentSlugs: [component.slug],
          })
          return component.tagIds
        }),

      listComponentHistory: (componentId, limit = 100) =>
        repo.listComponentHistory({ id: componentId }, limit),

      getMeshHistory: (input) =>
        repo
          .getGraphHistory({
            graph: input.graph,
            period: input,
            keys: input.fields.filter(isLatencyKey),
          })
          .pipe(
            Effect.map((history) =>
              buildMeshHistory({ ...history, tagSlugs: input.tags, fieldKeys: input.fields }),
            ),
          ),

      getNodeHistory: (input) =>
        repo
          .getNodeHistory({
            componentId: input.componentId,
            period: input,
            checksLimit: LISTED_CHECKS,
          })
          .pipe(
            Effect.map(({ recordedFrom, entries: all, ...history }) => {
              const { entries, completeFromMs } = limitChanges(all)
              return {
                ...history,
                entries: [...entries].reverse(),
                recordedFromMs: Math.max(Date.parse(recordedFrom), completeFromMs ?? 0),
              }
            }),
          ),

      listNodeHistoryBySlug: (slug, limit = 100, graphSlug) =>
        nodeTarget(slug, graphSlug).pipe(
          Effect.flatMap((target) => repo.listComponentHistory(target, limit)),
        ),
    }
    return service
  }),
)
