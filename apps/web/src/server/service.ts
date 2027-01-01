import { Context, Effect, Layer } from 'effect'
import { DEFAULT_GRAPH_ID, DEFAULT_GRAPH_SLUG } from '@/db/schema'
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
} from '@/domain/alert-tags'
import { getCheckinMaxAgeMinutes, isCheckinOverdue } from '@/domain/alerts'
import { isValidCustomFieldKey } from '@/domain/field-groups'
import { buildMeshHistory, type MeshHistory } from '@/domain/mesh-history'
import {
  isJobFailing,
  isJobOverdue,
  jobField,
  listJobs,
} from '@/domain/jobs'
import {
  buildGraphExport,
  parseAndValidateGraphJson,
} from '@/domain/graph-json'
import {
  diffCustomFields,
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
  DependencyItem,
  DowntimeEventItem,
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
  type ComponentChangeDecision,
} from './repo'

export interface MeshSnapshot {
  readonly graph: GraphItem
  readonly graphs: ReadonlyArray<GraphItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tagSchedules: ReadonlyArray<TagScheduleItem>
  readonly tagScheduleEval: TagScheduleEvaluation
  readonly subscriptions: ReadonlyArray<SubscriptionItem>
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
    id: string,
  ) => Effect.Effect<void, DomainError>
  readonly getMeshSnapshot: (
    user: SessionUser | null,
    graphSlug?: string,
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

const MUTED_TAG_INPUT: Omit<CreateTagInput, 'graphId'> = {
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

interface StatusDecisionInput {
  readonly statusTags: ReadonlyArray<string>
  readonly managedTags: ReadonlyArray<string>
  readonly autoCreateTag: ((slug: string) => ProbeAutoCreateTag) | null
  readonly customFields: Readonly<Record<string, string | number | boolean | null>> | null
}

/** Newest checks listed for one component. */
const LISTED_CHECKS = 200

/** A period without a start begins with the oldest record. */
function resolvePeriod(
  input: { readonly startMs: number | null; readonly endMs: number | null },
  recordedFrom: ReadonlyArray<string>,
) {
  const nowMs = Date.now()
  const startMs =
    input.startMs ??
    recordedFrom.map((iso) => Date.parse(iso)).reduce((a, b) => Math.min(a, b), nowMs - 60_000)
  return { nowMs, startMs, endMs: Math.max(startMs + 1_000, input.endMs ?? nowMs) }
}

function validateTagStyleSync(
  color: string | null,
  lineWidth: number | null,
): ValidationError | null {
  if (color !== null && !parseHexColor(color)) {
    return new ValidationError({
      message: 'Tag color must be a valid hex color (e.g. #2563eb).',
    })
  }
  if (
    lineWidth !== null &&
    (!Number.isInteger(lineWidth) || lineWidth < 1 || lineWidth > 5)
  ) {
    return new ValidationError({
      message: 'Line width must be an integer between 1 and 5.',
    })
  }
  return null
}

function validateTagStyle(color: string | null, lineWidth: number | null) {
  const err = validateTagStyleSync(color, lineWidth)
  return err ? Effect.fail(err) : Effect.void
}

function mergeCustomFields(
  current: CustomFieldsMap,
  patch: Readonly<Record<string, string | number | boolean | null>>,
): CustomFieldsMap {
  const merged: Record<string, string | number | boolean> = { ...current }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete merged[k]
    } else {
      merged[k] = v
    }
  }
  return merged
}

function buildStatusDecision(
  user: SessionUser | null,
  component: ComponentItem,
  tags: ReadonlyArray<TagItem>,
  input: StatusDecisionInput,
): ComponentChangeDecision<ApplyNodeProbeStatusResult, DomainError> {
  const statusSlugs = [
    ...new Set(input.statusTags.map((t) => t.trim().toLowerCase())),
  ]
  if (statusSlugs.some((t) => !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(t))) {
    return {
      ok: false,
      error: new ValidationError({
        message:
          'statusTag must use lowercase letters, digits, hyphens, and optional dot-separated prefixes (e.g. probe.status.up).',
      }),
    }
  }
  if (!canManageComponent(user, component)) {
    return {
      ok: false,
      error: new ForbiddenError({
        message:
          'Valid API token or owner/admin session is required to update node probe status.',
      }),
    }
  }

  const nodeTagBySlug = new Map(
    tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
  )
  const createTags: Array<CreateTagInput> = []
  for (const statusSlug of statusSlugs) {
    const existing = nodeTagBySlug.get(statusSlug)
    if (existing && existing.computedRule !== null) {
      return {
        ok: false,
        error: new ValidationError({
          message: `Tag "${statusSlug}" is a computed tag and cannot be assigned by a probe.`,
        }),
      }
    }
    if (!existing) {
      const style = input.autoCreateTag?.(statusSlug)
      if (!style) {
        return {
          ok: false,
          error: new NotFoundError({ entity: 'NodeTag', id: statusSlug }),
        }
      }
      const styleErr = validateTagStyleSync(style.color, style.lineWidth)
      if (styleErr) return { ok: false, error: styleErr }
      createTags.push({
        graphId: component.graphId,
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
    ok: true,
    spec: {
      createTags,
      tagIds: preservedTagIds,
      addTagSlugs: statusSlugs,
      ...(nextCustomFields !== undefined ? { customFields: nextCustomFields } : {}),
      history: { kind: 'probe', actor: user?.name ?? 'probe' },
      result: ({ component: after, tags: allTags, tagChanged }) => {
        const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))
        const afterSlugs = after.tagIds
          .map((id) => tagSlugById.get(id))
          .filter((s): s is string => Boolean(s))
          .sort()
        return {
          componentId: after.id,
          slug: after.slug,
          statusTag: statusSlugs[0] ?? null,
          tagChanged,
          tags: afterSlugs,
          customFields: after.customFields,
        }
      },
    },
  }
}

/** Computes job fields and failing job tags from the current component inside a transaction. */
function buildJobsDecision(
  component: ComponentItem,
  tags: ReadonlyArray<TagItem>,
  fields: Readonly<Record<string, string | number | null>>,
): ComponentChangeDecision<ApplyNodeProbeStatusResult, DomainError> {
  const nextFields = mergeCustomFields(component.customFields, fields)
  const jobs = listJobs({ customFields: nextFields })
  return buildStatusDecision(CHECKIN_ACTOR, component, tags, {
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

function publishStatusResult(
  result: ApplyNodeProbeStatusResult,
  statusTags: ReadonlyArray<string>,
): void {
  const normalized = [...new Set(statusTags.map((t) => t.trim().toLowerCase()))]
  publishMeshEvent({
    type: 'probe.updated',
    reason: `probe:${result.slug}:${normalized.join('+') || 'cleared'}`,
    componentSlugs: [result.slug],
    ...(result.statusTag === null ? {} : { tagSlug: result.statusTag }),
  })
}

export const BlastMeshServiceLive = Layer.effect(
  BlastMeshService,
  Effect.gen(function* () {
    const repo = yield* BlastMeshRepo

    const resolveGraph = (graphSlug?: string) =>
      Effect.gen(function* () {
        const allGraphs = yield* repo.listGraphs()
        const normalized = graphSlug?.trim().toLowerCase()
        const found =
          (normalized
            ? allGraphs.find((g) => g.slug === normalized || g.id === normalized)
            : allGraphs.find((g) => g.slug === DEFAULT_GRAPH_SLUG)) ??
          allGraphs[0]
        if (!found) {
          return yield* new NotFoundError({
            entity: 'Graph',
            id: normalized ?? DEFAULT_GRAPH_SLUG,
          })
        }
        return { graph: found, graphs: allGraphs }
      })

    const validateTagIdsForScope = (
      tagIds: ReadonlyArray<string>,
      scope: TagScope,
      allTags: ReadonlyArray<TagItem>,
    ): { readonly ok: true; readonly ids: ReadonlyArray<string> } | { readonly ok: false; readonly error: ValidationError } => {
      if (tagIds.length === 0) return { ok: true, ids: [] }
      const validSet = new Set(
        allTags
          .filter((t) => t.scope === scope && t.computedRule === null)
          .map((t) => t.id),
      )
      const invalid = tagIds.filter((id) => !validSet.has(id))
      if (invalid.length > 0) {
        return {
          ok: false,
          error: new ValidationError({
            message: `Invalid or computed ${scope} tag ID(s): ${invalid.join(', ')}`,
          }),
        }
      }
      return { ok: true, ids: Array.from(new Set(tagIds)) }
    }

    const filterValidTagsForScope = (
      tagIds: ReadonlyArray<string>,
      scope: TagScope,
      graphId: string = DEFAULT_GRAPH_ID,
    ) =>
      Effect.gen(function* () {
        if (tagIds.length === 0) return [] as Array<string>
        const allTags = yield* repo.listTags(graphId)
        const checked = validateTagIdsForScope(tagIds, scope, allTags)
        if (!checked.ok) return yield* checked.error
        return [...checked.ids]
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
      graphId: string,
    ) =>
      Effect.gen(function* () {
        const bySlug = new Map(
          (yield* repo.listTags(graphId))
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

      deleteGraph: (user, id) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can delete graphs.',
            })
          }
          const allGraphs = yield* repo.listGraphs()
          if (allGraphs.length <= 1) {
            return yield* new ValidationError({
              message: 'Cannot delete the last remaining graph.',
            })
          }
          yield* repo.deleteGraph(id)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `graph:deleted:${id}`,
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

      getMeshSnapshot: (user, graphSlug) =>
        Effect.gen(function* () {
          const { graph, graphs } = yield* resolveGraph(graphSlug)
          const {
            tags,
            customFields,
            components,
            dependencies,
            events,
            tagSchedules,
            subscriptions,
          } = yield* repo.getGraphState(graph.id, user?.sub)

          const nowMs = Date.now()
          const tagScheduleEval = evaluateTagSchedules(tagSchedules, nowMs)
          const monitoredComponentIds = subscriptions.map((s) => s.componentId)
          const propagation = computeImpactPropagation({
            components,
            dependencies,
            events,
            monitoredComponentIds,
          })
          const computedFields = evaluateComputedFields({
            components,
            dependencies,
            events,
            tags,
            customFields,
            tagSchedules,
            nowMs,
          })
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
            tagSchedules,
            nowMs,
          })

          return {
            graph,
            graphs,
            tags,
            customFields,
            components,
            dependencies,
            events,
            tagSchedules,
            tagScheduleEval,
            subscriptions,
            propagation,
            computedFields,
            computedTags,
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
          if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(slug)) {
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
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'node',
            targetGraphId,
          )
          const created = yield* repo.createComponent({
            ...input,
            graphId: targetGraphId,
            slug,
            name: input.name.trim(),
            team: input.team.trim(),
            description: input.description.trim(),
            tagIds: validTagIds,
          })
          const allTags = yield* repo.listTags(targetGraphId)
          const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))
          const addedSlugs = created.tagIds
            .map((id) => tagSlugById.get(id))
            .filter((s): s is string => Boolean(s))
            .sort()
          const initialFields = diffCustomFields({}, created.customFields)
          yield* repo.recordComponentHistory({
            componentId: created.id,
            kind: 'created',
            actor: user?.name ?? 'system',
            tagsAdded: addedSlugs,
            tagsRemoved: [],
            fieldChanges: initialFields,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:created:${created.slug}`,
            componentSlugs: [created.slug],
          })
          return created
        }),

      setComponentTags: (user, input) =>
        Effect.gen(function* () {
          const outcome = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component, tags }): ComponentChangeDecision<
              { readonly slug: string; readonly tagIds: ReadonlyArray<string> },
              DomainError
            > => {
              if (!canManageComponent(user, component)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'Only admins or the owning team can edit tags on this component.',
                  }),
                }
              }
              const checked = validateTagIdsForScope(input.tagIds, 'node', tags)
              if (!checked.ok) return { ok: false, error: checked.error }
              return {
                ok: true,
                spec: {
                  tagIds: checked.ids,
                  history: { kind: 'tags', actor: user?.name ?? 'system' },
                  result: ({ component: after }) => ({
                    slug: after.slug,
                    tagIds: after.tagIds,
                  }),
                },
              }
            },
          )
          const saved = outcome!
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:tags:${saved.slug}`,
            componentSlugs: [saved.slug],
          })
          return saved.tagIds
        }),

      setComponentCustomFields: (user, input) =>
        Effect.gen(function* () {
          const outcome = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component }): ComponentChangeDecision<
              { readonly slug: string; readonly customFields: CustomFieldsMap },
              DomainError
            > => {
              if (!canManageComponent(user, component)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'Only admins or the owning team can edit custom fields on this component.',
                  }),
                }
              }
              return {
                ok: true,
                spec: {
                  customFields: input.customFields,
                  history: { kind: 'fields', actor: user?.name ?? 'system' },
                  result: ({ component: after }) => ({
                    slug: after.slug,
                    customFields: after.customFields,
                  }),
                },
              }
            },
          )
          const saved = outcome!
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:fields:${saved.slug}`,
            componentSlugs: [saved.slug],
          })
          return saved.customFields
        }),

      createDependency: (user, input) =>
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
              message:
                'You do not have permission to link these components.',
            })
          }
          const depGraphId = source.graphId ?? DEFAULT_GRAPH_ID
          if ((target.graphId ?? DEFAULT_GRAPH_ID) !== depGraphId) {
            return yield* new ValidationError({
              message: 'Cannot link components from different graphs.',
            })
          }
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'dependency',
            depGraphId,
          )
          const created = yield* repo.createDependency({
            ...input,
            graphId: depGraphId,
            impactDescription: input.impactDescription.trim(),
            tagIds: validTagIds,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:created:${source.slug}:${target.slug}`,
            componentSlugs: [source.slug, target.slug],
          })
          return created
        }),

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
            type: input.type,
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
          const outcome = yield* repo.changeDependency(
            input.dependencyId,
            ({ source, target, tags }) => {
              if (!canManageDependencies(user, source, target)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'You do not have permission to edit tags on this dependency.',
                  }) as DomainError,
                }
              }
              const checked = validateTagIdsForScope(
                input.tagIds,
                'dependency',
                tags,
              )
              if (!checked.ok) return { ok: false, error: checked.error }
              return {
                ok: true,
                spec: {
                  tagIds: checked.ids,
                  result: ({ dependency }) => ({
                    sourceSlug: source.slug,
                    targetSlug: target.slug,
                    tagIds: dependency.tagIds,
                  }),
                },
              }
            },
          )
          const saved = outcome!
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:tags:${saved.sourceSlug}:${saved.targetSlug}`,
            componentSlugs: [saved.sourceSlug, saved.targetSlug],
          })
          return saved.tagIds
        }),

      setDependencyCustomFields: (user, input) =>
        Effect.gen(function* () {
          const outcome = yield* repo.changeDependency(
            input.dependencyId,
            ({ source, target }) => {
              if (!canManageDependencies(user, source, target)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'You do not have permission to edit custom fields on this dependency.',
                  }) as DomainError,
                }
              }
              return {
                ok: true,
                spec: {
                  customFields: input.customFields,
                  result: ({ dependency }) => ({
                    sourceSlug: source.slug,
                    targetSlug: target.slug,
                    customFields: dependency.customFields,
                  }),
                },
              }
            },
          )
          const saved = outcome!
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `dep:fields:${saved.sourceSlug}:${saved.targetSlug}`,
            componentSlugs: [saved.sourceSlug, saved.targetSlug],
          })
          return saved.customFields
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
          const { graph } = yield* resolveGraph(options?.graphSlug)
          const {
            tags,
            customFields,
            components,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(graph.id)
          return buildGraphExport({
            tags,
            customFields,
            components,
            dependencies,
            events,
            tagSchedules,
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
          const { graph } = yield* resolveGraph(input.graphId)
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
          const { graph } = yield* resolveGraph(graphSlug)
          const {
            tags,
            customFields: customFieldDefs,
            components,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(graph.id)
          const nowMs = Date.now()
          const scheduleEval = evaluateTagSchedules(tagSchedules, nowMs)
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
            tagSchedules,
            nowMs,
          })
          const computedFields = evaluateComputedFields({
            components,
            dependencies,
            events,
            tags,
            customFields: customFieldDefs,
            tagSchedules,
            nowMs,
          })
          const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))

          return components
            .slice()
            .sort((a, b) => a.slug.localeCompare(b.slug))
            .map((c) => {
              const compComputed: Record<string, string | number> = {}
              for (const [k, evalResult] of Object.entries(
                computedFields[c.id] ?? {},
              )) {
                if (evalResult.value !== null) {
                  compComputed[k] = evalResult.value
                }
              }
              const mergedTagIds = Array.from(
                new Set([
                  ...c.tagIds,
                  ...(scheduleEval.activeTagIdsByComponent[c.id] ?? []),
                ]),
              )
              return {
                id: c.id,
                slug: c.slug,
                name: c.name,
                team: c.team,
                tags: mergedTagIds
                  .map((id) => tagSlugById.get(id))
                  .filter((s): s is string => Boolean(s))
                  .sort(),
                computedTags: (computedTags.nodeTagIdsByComponent[c.id] ?? [])
                  .map((id) => tagSlugById.get(id))
                  .filter((s): s is string => Boolean(s))
                  .sort(),
                customFields: c.customFields,
                computedFields: compComputed,
              }
            })
        }),

      getNodeForApi: (slug, graphSlug) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(graphSlug)
          const normalized = slug.trim().toLowerCase()
          const {
            tags,
            customFields: customFieldDefs,
            components,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(graph.id)
          const component = components.find((c) => c.slug === normalized)
          if (!component) {
            return yield* new NotFoundError({
              entity: 'Component',
              id: normalized,
            })
          }
          const nowMs = Date.now()
          const scheduleEval = evaluateTagSchedules(tagSchedules, nowMs)
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
            tagSchedules,
            nowMs,
          })
          const computedFields = evaluateComputedFields({
            components,
            dependencies,
            events,
            tags,
            customFields: customFieldDefs,
            tagSchedules,
            nowMs,
          })
          const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
          const compComputed: Record<string, string | number> = {}
          for (const [k, evalResult] of Object.entries(
            computedFields[component.id] ?? {},
          )) {
            if (evalResult.value !== null) {
              compComputed[k] = evalResult.value
            }
          }
          const mergedTagIds = Array.from(
            new Set([
              ...component.tagIds,
              ...(scheduleEval.activeTagIdsByComponent[component.id] ?? []),
            ]),
          )
          return {
            id: component.id,
            slug: component.slug,
            name: component.name,
            team: component.team,
            tags: mergedTagIds
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            computedTags: (
              computedTags.nodeTagIdsByComponent[component.id] ?? []
            )
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            customFields: component.customFields,
            computedFields: compComputed,
          }
        }),

      patchNodeMeta: (user, input) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(input.graphSlug)
          const graphId = graph.id
          const slug = input.slug.trim().toLowerCase()

          const patched = yield* repo.changeComponent(
            { graphId, slug },
            ({ component, tags }): ComponentChangeDecision<
              { readonly id: string; readonly slug: string },
              DomainError
            > => {
              if (!canManageComponent(user, component)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'Valid API token or owner/admin session is required to update node metadata.',
                  }),
                }
              }

              const nodeTagBySlug = new Map(
                tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
              )
              const createTags: Array<CreateTagInput> = []
              const addTagSlugs: Array<string> = []
              let createMuted = false

              const resolveManualTag = (
                rawSlug: string,
              ):
                | { readonly ok: true; readonly id?: string; readonly pendingSlug?: string }
                | { readonly ok: false; readonly error: ValidationError } => {
                const s = rawSlug.trim().toLowerCase()
                const tag = nodeTagBySlug.get(s)
                if (!tag) {
                  if (s === ALERTS_MUTED_TAG) {
                    if (!createMuted) {
                      createMuted = true
                      createTags.push({ ...MUTED_TAG_INPUT, graphId })
                    }
                    return { ok: true, pendingSlug: s }
                  }
                  return {
                    ok: false,
                    error: new ValidationError({
                      message: `Unknown node tag "${s}".`,
                    }),
                  }
                }
                if (tag.computedRule !== null) {
                  return {
                    ok: false,
                    error: new ValidationError({
                      message: `Tag "${s}" is computed and cannot be manually assigned.`,
                    }),
                  }
                }
                return { ok: true, id: tag.id }
              }

              let nextTagIds = [...component.tagIds]
              let tagsTouched = false

              if (input.tags !== null) {
                tagsTouched = true
                const resolved: Array<string> = []
                for (const s of input.tags) {
                  const res = resolveManualTag(s)
                  if (!res.ok) return { ok: false, error: res.error }
                  if (res.id) resolved.push(res.id)
                  if (res.pendingSlug) addTagSlugs.push(res.pendingSlug)
                }
                nextTagIds = Array.from(new Set(resolved))
              }
              if (input.addTags !== null && input.addTags.length > 0) {
                tagsTouched = true
                for (const s of input.addTags) {
                  const res = resolveManualTag(s)
                  if (!res.ok) return { ok: false, error: res.error }
                  if (res.id && !nextTagIds.includes(res.id)) nextTagIds.push(res.id)
                  if (res.pendingSlug) addTagSlugs.push(res.pendingSlug)
                }
              }
              if (input.removeTags !== null && input.removeTags.length > 0) {
                tagsTouched = true
                const removeSlugs = new Set(
                  input.removeTags.map((s) => s.trim().toLowerCase()),
                )
                const toRemove = new Set(
                  input.removeTags
                    .map((s) => nodeTagBySlug.get(s.trim().toLowerCase())?.id)
                    .filter((id): id is string => Boolean(id)),
                )
                nextTagIds = nextTagIds.filter((id) => !toRemove.has(id))
                for (let i = addTagSlugs.length - 1; i >= 0; i--) {
                  if (removeSlugs.has(addTagSlugs[i]!)) addTagSlugs.splice(i, 1)
                }
              }

              const nextFields =
                input.customFields !== null
                  ? mergeCustomFields(component.customFields, input.customFields)
                  : undefined

              return {
                ok: true,
                spec: {
                  createTags,
                  ...(tagsTouched ? { tagIds: nextTagIds, addTagSlugs } : {}),
                  ...(nextFields !== undefined ? { customFields: nextFields } : {}),
                  history: {
                    kind: ({ tagsAdded, tagsRemoved, fieldChanges }) =>
                      fieldChanges.length > 0 &&
                      tagsAdded.length === 0 &&
                      tagsRemoved.length === 0
                        ? 'fields'
                        : 'tags',
                    actor: user?.name ?? 'api',
                  },
                  result: { id: component.id, slug: component.slug },
                },
              }
            },
          )

          const { id: componentId } = patched!
          // Recompute fresh API view consistently
          const {
            tags: allTags,
            customFields: customFieldDefs,
            components: updatedComponents,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(graphId)
          const updated = updatedComponents.find((c) => c.id === componentId)!
          const nowMs = Date.now()
          const computedTags = evaluateComputedTags({
            components: updatedComponents,
            dependencies,
            events,
            tags: allTags,
            tagSchedules,
            nowMs,
          })
          const computedFields = evaluateComputedFields({
            components: updatedComponents,
            dependencies,
            events,
            tags: allTags,
            customFields: customFieldDefs,
            tagSchedules,
            nowMs,
          })
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `node:patched:${updated.slug}`,
            componentSlugs: [updated.slug],
          })
          const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))
          const compComputed: Record<string, string | number> = {}
          for (const [k, evalResult] of Object.entries(
            computedFields[updated.id] ?? {},
          )) {
            if (evalResult.value !== null) {
              compComputed[k] = evalResult.value
            }
          }
          return {
            id: updated.id,
            slug: updated.slug,
            name: updated.name,
            team: updated.team,
            tags: updated.tagIds
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            computedTags: (computedTags.nodeTagIdsByComponent[updated.id] ?? [])
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            customFields: updated.customFields,
            computedFields: compComputed,
          }
        }),

      listEdgesForApi: (graphSlug) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(graphSlug)
          const {
            tags,
            components,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(graph.id)
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
            tagSchedules,
          })
          const tagSlugById = new Map(tags.map((t) => [t.id, t.slug]))
          const compSlugById = new Map(components.map((c) => [c.id, c.slug]))

          return dependencies
            .map((d) => ({
              id: d.id,
              source: compSlugById.get(d.sourceId) ?? d.sourceId,
              target: compSlugById.get(d.targetId) ?? d.targetId,
              type: d.type,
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
          const outcome = yield* repo.changeDependency(
            input.id,
            ({ dependency: dep, source, target, tags: allTags }) => {
              if (!canManageDependencies(user, source, target)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'Valid API token or owner/admin session is required to update edge metadata.',
                  }) as DomainError,
                }
              }

              const depTagBySlug = new Map(
                allTags
                  .filter((t) => t.scope === 'dependency')
                  .map((t) => [t.slug, t]),
              )

              const resolveManualDepTagId = (
                rawSlug: string,
              ):
                | { readonly ok: true; readonly id: string }
                | { readonly ok: false; readonly error: ValidationError } => {
                const s = rawSlug.trim().toLowerCase()
                const tag = depTagBySlug.get(s)
                if (!tag) {
                  return {
                    ok: false,
                    error: new ValidationError({
                      message: `Unknown dependency tag "${s}".`,
                    }),
                  }
                }
                if (tag.computedRule !== null) {
                  return {
                    ok: false,
                    error: new ValidationError({
                      message: `Tag "${s}" is computed and cannot be manually assigned.`,
                    }),
                  }
                }
                return { ok: true, id: tag.id }
              }

              let nextTagIds = [...dep.tagIds]
              let tagsTouched = false

              if (input.tags !== null) {
                tagsTouched = true
                const resolved: Array<string> = []
                for (const s of input.tags) {
                  const res = resolveManualDepTagId(s)
                  if (!res.ok) return { ok: false, error: res.error }
                  resolved.push(res.id)
                }
                nextTagIds = Array.from(new Set(resolved))
              }
              if (input.addTags !== null && input.addTags.length > 0) {
                tagsTouched = true
                for (const s of input.addTags) {
                  const res = resolveManualDepTagId(s)
                  if (!res.ok) return { ok: false, error: res.error }
                  if (!nextTagIds.includes(res.id)) nextTagIds.push(res.id)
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
                ok: true,
                spec: {
                  ...(tagsTouched ? { tagIds: nextTagIds } : {}),
                  ...(nextFields !== undefined ? { customFields: nextFields } : {}),
                  result: ({ dependency }) => ({
                    dependency,
                    sourceSlug: source.slug,
                    targetSlug: target.slug,
                    graphId: source.graphId ?? DEFAULT_GRAPH_ID,
                  }),
                },
              }
            },
          )

          const { dependency, sourceSlug, targetSlug, graphId: edgeGraphId } = outcome!
          const {
            tags: allTags,
            components,
            dependencies,
            events,
            tagSchedules,
          } = yield* repo.getGraphState(edgeGraphId)
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags: allTags,
            tagSchedules,
          })
          const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))

          publishMeshEvent({
            type: 'mesh.updated',
            reason: `edge:patched:${sourceSlug}:${targetSlug}`,
            componentSlugs: [sourceSlug, targetSlug],
          })

          return {
            id: dependency.id,
            source: sourceSlug,
            target: targetSlug,
            type: dependency.type,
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
          const { graph } = yield* resolveGraph(input.graphSlug)
          const slug = input.slug.trim().toLowerCase()
          const statusSlug = input.statusTag.trim().toLowerCase()
          const { autoCreateTag } = input
          const result = (yield* repo.changeComponent(
            { graphId: graph.id, slug },
            ({ component, tags }) => {
              if (getCheckinMaxAgeMinutes(component) !== null) {
                return {
                  ok: false,
                  error: new ConflictError({
                    message: `"${slug}" reports through check-ins, so probe results are ignored.`,
                  }),
                }
              }
              return buildStatusDecision(user, component, tags, {
                statusTags: [statusSlug],
                managedTags: input.managedTags,
                autoCreateTag: autoCreateTag && (() => autoCreateTag),
                customFields: input.customFields,
              })
            },
          ))!
          yield* repo.recordCheck({
            componentId: result.componentId,
            values: Object.entries(input.customFields ?? {})
              .filter(([key]) => isLatencyKey(key))
              .map(([key, v]) => [key, typeof v === 'number' ? v : null] as const),
            statusSlugs: [statusSlug],
          })
          publishStatusResult(result, [statusSlug])
          return result
        }),

      recordCheckin: (input) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(input.graphSlug)
          const slug = input.slug.trim().toLowerCase()
          const resultFields = {
            last_at: new Date().toISOString(),
            last_status: input.status,
            message: input.message?.trim().slice(0, 500) || null,
            duration_seconds: input.durationSeconds ?? null,
          }
          if (input.job !== undefined) {
            const jobId = input.job.trim().toLowerCase()
            const changed = {
              ...resultFields,
              last_tag: input.tag?.trim().toLowerCase() || null,
              expected_since: null,
            }
            const fields = Object.fromEntries(
              Object.entries(changed).map(([leaf, v]) => [jobField(jobId, leaf), v]),
            )
            const res = (yield* repo.changeComponent(
              { graphId: graph.id, slug },
              ({ component, tags }) => {
                if (!listJobs(component).some((j) => j.id === jobId)) {
                  return {
                    ok: false,
                    error: new NotFoundError({
                      entity: 'Job',
                      id: `${slug}#${jobId}`,
                    }),
                  }
                }
                return buildJobsDecision(component, tags, fields)
              },
            ))!
            publishStatusResult(res, res.statusTag ? [res.statusTag] : [])
            return res
          }

          const up = input.status === 'ok'
          const statusSlug = up ? STATUS_TAG_UP : STATUS_TAG_DOWN
          const customFields = Object.fromEntries(
            Object.entries(resultFields).map(([leaf, v]) => [`checkin.${leaf}`, v]),
          )
          const res = (yield* repo.changeComponent(
            { graphId: graph.id, slug },
            ({ component, tags }) => {
              // Also keeps the narrow check-in token away from probed components.
              if (getCheckinMaxAgeMinutes(component) === null) {
                return {
                  ok: false,
                  error: new ConflictError({
                    message: `"${slug}" does not expect check-ins. Set its custom field checkin.max_age_minutes first.`,
                  }),
                }
              }
              return buildStatusDecision(CHECKIN_ACTOR, component, tags, {
                statusTags: [statusSlug],
                managedTags: [STATUS_TAG_UP, STATUS_TAG_DOWN],
                autoCreateTag: () =>
                  up ? STATUS_TAG_UP_STYLE : STATUS_TAG_DOWN_STYLE,
                customFields,
              })
            },
          ))!
          yield* repo.recordCheck({
            componentId: res.componentId,
            values: [],
            statusSlugs: [statusSlug],
          })
          publishStatusResult(res, [statusSlug])
          return res
        }),

      markOverdueCheckins: (nowMs) =>
        Effect.gen(function* () {
          const marked: Array<string> = []
          const isDue = (job: ReturnType<typeof listJobs>[number]) =>
            !isJobFailing(job) &&
            ((job.lastAt === null && job.expectedSince === null) || isJobOverdue(job, nowMs))
          const isLate = (c: ComponentItem) => {
            const status = c.customFields['checkin.last_status']
            // A failed job is down already; keep its own message.
            return status !== 'overdue' && status !== 'fail' && isCheckinOverdue(c, nowMs)
          }
          // Most rounds find nothing, so the lists decide whether a change is worth trying.
          // The change decides again, because a check-in may have arrived since.
          const ignoreMissing = <A>(
            effect: Effect.Effect<A | null, DomainError>,
          ) =>
            effect.pipe(
              Effect.catchTag('NotFoundError', () => Effect.succeed(null)),
            )

          for (const graph of yield* repo.listGraphs()) {
            const components = yield* repo.listComponents(graph.id)
            let tags = yield* repo.listTags(graph.id)
            const missing = Object.entries(JOB_TAGS).filter(
              ([slug]) => !tags.some((t) => t.scope === 'node' && t.slug === slug),
            )
            // There from the start, so that their levels can be set before the first failure.
            if (missing.length > 0 && components.some((c) => listJobs(c).length > 0)) {
              for (const [slug, template] of missing) {
                yield* repo.ensureTag({
                  graphId: graph.id,
                  scope: 'node',
                  slug,
                  ...template,
                  animationType: null,
                  computedRule: null,
                })
              }
              tags = yield* repo.listTags(graph.id)
            }
            for (const component of components) {
              const due = listJobs(component).filter(isDue)
              for (const { id } of due) {
                const outcome = yield* ignoreMissing(
                  repo.changeComponent(
                    { id: component.id },
                    ({ component: current, tags: currentTags }): ComponentChangeDecision<
                      { readonly marked: boolean; readonly result: ApplyNodeProbeStatusResult | null },
                      DomainError
                    > => {
                      const job = listJobs(current).find((j) => j.id === id)
                      if (!job || !isDue(job)) return { ok: true, spec: null }
                      if (job.lastAt === null && job.expectedSince === null) {
                        return {
                          ok: true,
                          spec: {
                            customFields: {
                              ...current.customFields,
                              [jobField(id, 'expected_since')]: new Date(nowMs).toISOString(),
                            },
                            result: { marked: false, result: null },
                          },
                        }
                      }
                      const limit = formatMinutesCompact(Math.round(job.maxAgeMinutes))
                      const decision = buildJobsDecision(current, currentTags, {
                        [jobField(id, 'last_status')]: 'overdue',
                        [jobField(id, 'message')]:
                          job.lastAt === null
                            ? `never checked in (expected within ${limit})`
                            : `no check-in within ${limit}`,
                      })
                      if (!decision.ok || decision.spec === null) {
                        return decision as ComponentChangeDecision<
                          { readonly marked: boolean; readonly result: ApplyNodeProbeStatusResult | null },
                          DomainError
                        >
                      }
                      const innerResult = decision.spec.result
                      return {
                        ok: true,
                        spec: {
                          ...decision.spec,
                          result: (after) => ({
                            marked: true,
                            result:
                              typeof innerResult === 'function'
                                ? innerResult(after)
                                : innerResult,
                          }),
                        },
                      }
                    },
                  ),
                )
                if (outcome?.marked && outcome.result) {
                  publishStatusResult(
                    outcome.result,
                    outcome.result.statusTag ? [outcome.result.statusTag] : [],
                  )
                  marked.push(`${component.slug}#${id}`)
                }
              }
              // The tag of a job, or the tags in use, may have changed since its last report.
              if (due.length > 0 || !hasJobTags(component, tags)) {
                const synced = yield* ignoreMissing(
                  repo.changeComponent(
                    { id: component.id },
                    ({ component: current, tags: currentTags }) => {
                      if (
                        listJobs(current).length === 0 ||
                        hasJobTags(current, currentTags)
                      ) {
                        return { ok: true, spec: null }
                      }
                      return buildJobsDecision(current, currentTags, {})
                    },
                  ),
                )
                if (synced) {
                  publishStatusResult(
                    synced,
                    synced.statusTag ? [synced.statusTag] : [],
                  )
                }
              }
              if (isLate(component)) {
                const overdueRes = yield* ignoreMissing(
                  repo.changeComponent(
                    { id: component.id },
                    ({ component: current, tags: currentTags }) => {
                      if (!isLate(current)) return { ok: true, spec: null }
                      const last = current.customFields['checkin.last_at']
                      const limit = formatMinutesCompact(
                        Math.round(getCheckinMaxAgeMinutes(current)!),
                      )
                      return buildStatusDecision(CHECKIN_ACTOR, current, currentTags, {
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
                  publishStatusResult(overdueRes, [STATUS_TAG_DOWN])
                  marked.push(overdueRes.slug)
                }
              }
            }
          }
          return marked
        }),

      createNodeForApi: (user, input) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const { graph } = yield* resolveGraph(input.graphSlug)
          const tagIds = yield* resolveTagIds(input.tags, 'node', graph.id)
          for (const key of Object.keys(input.customFields)) {
            if (!isValidCustomFieldKey(key)) {
              return yield* new ValidationError({
                message: `Invalid custom field key "${key}".`,
              })
            }
          }
          yield* service.createComponent(user, {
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
          return yield* service.getNodeForApi(
            input.slug.trim().toLowerCase(),
            graph.slug,
          )
        }),

      deleteNode: (user, slug, graphSlug) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const { graph } = yield* resolveGraph(graphSlug)
          const normalized = slug.trim().toLowerCase()
          const component = (yield* repo.listComponents(graph.id)).find(
            (c) => c.slug === normalized,
          )
          if (!component) {
            return yield* new NotFoundError({ entity: 'Component', id: normalized })
          }
          yield* repo.deleteComponent(component.id)
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:deleted:${component.slug}`,
            componentSlugs: [component.slug],
          })
          return { deleted: component.slug }
        }),

      createEdgeForApi: (user, input) =>
        Effect.gen(function* () {
          yield* requireAdmin(user)
          const { graph } = yield* resolveGraph(input.graphSlug)
          const components = yield* repo.listComponents(graph.id)
          const find = (raw: string) => {
            const slug = raw.trim().toLowerCase()
            const found = components.find((c) => c.slug === slug)
            return found
              ? Effect.succeed(found)
              : Effect.fail(new NotFoundError({ entity: 'Component', id: slug }))
          }
          const source = yield* find(input.source)
          const target = yield* find(input.target)
          const existing = yield* repo.listDependencies(graph.id)
          if (
            existing.some(
              (d) => d.sourceId === source.id && d.targetId === target.id,
            )
          ) {
            return yield* new ConflictError({
              message: `Edge ${source.slug} -> ${target.slug} already exists.`,
            })
          }
          const created = yield* service.createDependency(user, {
            sourceId: source.id,
            targetId: target.id,
            type: input.type,
            impactDescription: input.impactDescription,
            tagIds: yield* resolveTagIds(input.tags, 'dependency', graph.id),
            customFields: {},
          })
          return (yield* service.listEdgesForApi(graph.slug)).find(
            (e) => e.id === created.id,
          )!
        }),

      setAlertsMuted: (user, input) =>
        Effect.gen(function* () {
          const outcome = yield* repo.changeComponent(
            { id: input.componentId },
            ({ component, tags }): ComponentChangeDecision<
              { readonly slug: string; readonly tagIds: ReadonlyArray<string> },
              DomainError
            > => {
              if (!canManageComponent(user, component)) {
                return {
                  ok: false,
                  error: new ForbiddenError({
                    message:
                      'Only admins or the owning team can edit tags on this component.',
                  }),
                }
              }
              const existing = tags.find(
                (t) => t.scope === 'node' && t.slug === ALERTS_MUTED_TAG,
              )
              if (input.muted) {
                return {
                  ok: true,
                  spec: {
                    ...(existing
                      ? { tagIds: Array.from(new Set([...component.tagIds, existing.id])) }
                      : {
                          createTags: [{ ...MUTED_TAG_INPUT, graphId: component.graphId }],
                          tagIds: component.tagIds,
                          addTagSlugs: [ALERTS_MUTED_TAG],
                        }),
                    history: { kind: 'tags', actor: user?.name ?? 'system' },
                    result: ({ component: after }) => ({
                      slug: after.slug,
                      tagIds: after.tagIds,
                    }),
                  },
                }
              }
              return {
                ok: true,
                spec: {
                  tagIds: existing
                    ? component.tagIds.filter((id) => id !== existing.id)
                    : component.tagIds,
                  history: { kind: 'tags', actor: user?.name ?? 'system' },
                  result: ({ component: after }) => ({
                    slug: after.slug,
                    tagIds: after.tagIds,
                  }),
                },
              }
            },
          )
          const saved = outcome!
          publishMeshEvent({
            type: 'mesh.updated',
            reason: `component:tags:${saved.slug}`,
            componentSlugs: [saved.slug],
          })
          return saved.tagIds
        }),

      listComponentHistory: (componentId, limit = 100) =>
        Effect.gen(function* () {
          yield* repo.getComponentById(componentId)
          return yield* repo.listComponentHistory(componentId, limit)
        }),

      getMeshHistory: (input) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(input.graph)
          const { components, tags } = yield* repo.getGraphState(graph.id)
          const componentIds = components.map((c) => c.id)
          // All entries up to now: the past is worked out backwards from the current state.
          const { entries, recordedFrom } = yield* repo.listHistoryOfComponents(
            componentIds,
            input.startMs === null ? null : new Date(input.startMs).toISOString(),
          )
          const period = resolvePeriod(input, [...recordedFrom.values()])
          const keys = input.fields.filter(isLatencyKey)
          const series =
            keys.length === 0 ? new Map() : yield* repo.readSeries({ ...period, componentIds, keys })
          return buildMeshHistory({
            ...period,
            components,
            tags,
            entries,
            recordedFrom,
            series,
            tagSlugs: input.tags,
            fieldKeys: input.fields,
          })
        }),

      getNodeHistory: (input) =>
        Effect.gen(function* () {
          const component = yield* repo.getComponentById(input.componentId)
          const all = yield* repo.listHistoryOfComponents(
            [component.id],
            input.startMs === null ? null : new Date(input.startMs).toISOString(),
          )
          const { recordedFrom } = all
          const { entries, completeFromMs } = limitChanges(all.entries)
          const from = recordedFrom.get(component.id)
          const period = resolvePeriod(input, [...recordedFrom.values()])
          const series = yield* repo.readSeries({
            ...period,
            componentIds: [component.id],
            keys: null,
          })
          return {
            ...period,
            entries: [...entries].reverse(),
            recordedFromMs:
              from === undefined ? completeFromMs : Math.max(Date.parse(from), completeFromMs ?? 0),
            series: series.get(component.id) ?? {},
            checks: yield* repo.listChecks({
              ...period,
              componentId: component.id,
              limit: LISTED_CHECKS,
            }),
          }
        }),

      listNodeHistoryBySlug: (slug, limit = 100, graphSlug) =>
        Effect.gen(function* () {
          const { graph } = yield* resolveGraph(graphSlug)
          const normalized = slug.trim().toLowerCase()
          const components = yield* repo.listComponents(graph.id)
          const component = components.find((c) => c.slug === normalized)
          if (!component) {
            return yield* new NotFoundError({
              entity: 'Component',
              id: normalized,
            })
          }
          return yield* repo.listComponentHistory(component.id, limit)
        }),
    }
    return service
  }),
)
