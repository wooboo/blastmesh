import { Context, Effect, Layer } from 'effect'
import {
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
import { isValidCustomFieldKey } from '@/domain/field-groups'
import {
  buildGraphExport,
  parseAndValidateGraphJson,
} from '@/domain/graph-json'
import {
  diffCustomFields,
  diffTagSlugs,
  shouldRecordProbeHistory,
} from '@/domain/history'
import {
  computeImpactPropagation,
  type PropagationSnapshot,
} from '@/domain/propagation'
import type {
  ApiEdgeItem,
  ApiNodeItem,
  ApplyNodeProbeStatusInput,
  ApplyNodeProbeStatusResult,
  ComponentHistoryEntry,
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
  GraphExportV1,
  ImportGraphInput,
  ImportGraphSummary,
  PatchEdgeMetaInput,
  PatchNodeMetaInput,
  SessionUser,
  SetComponentCustomFieldsInput,
  SetComponentTagsInput,
  SetDependencyCustomFieldsInput,
  SetDependencyTagsInput,
  SubscriptionItem,
  TagItem,
  TagScope,
  ToggleSubscriptionInput,
  UpdateDependencyInput,
  UpdateEventStatusInput,
  UpdateTagInput,
} from '@/domain/schema'
import { parseHexColor } from '@/domain/tag-style'
import {
  canCreateComponent,
  canManageComponent,
  canManageDependencies,
  canManageSubscriptions,
  canManageTags,
} from './rbac'
import { BlastMeshRepo } from './repo'

export interface MeshSnapshot {
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly subscriptions: ReadonlyArray<SubscriptionItem>
  readonly propagation: PropagationSnapshot
  readonly computedFields: ComputedFieldsByComponent
  readonly computedTags: ComputedTagsResult
}

export interface BlastMeshServiceShape {
  readonly getMeshSnapshot: (
    user: SessionUser | null,
  ) => Effect.Effect<MeshSnapshot, DomainError>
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
  readonly toggleSubscription: (
    user: SessionUser | null,
    input: ToggleSubscriptionInput,
  ) => Effect.Effect<{ readonly monitored: boolean }, DomainError>
  readonly exportGraph: (options?: {
    readonly includeEvents?: boolean
  }) => Effect.Effect<GraphExportV1, DomainError>
  readonly importGraph: (
    user: SessionUser | null,
    input: ImportGraphInput,
  ) => Effect.Effect<ImportGraphSummary, DomainError>
  readonly listNodesForApi: () => Effect.Effect<
    ReadonlyArray<ApiNodeItem>,
    DomainError
  >
  readonly getNodeForApi: (slug: string) => Effect.Effect<ApiNodeItem, DomainError>
  readonly patchNodeMeta: (
    user: SessionUser | null,
    input: PatchNodeMetaInput,
  ) => Effect.Effect<ApiNodeItem, DomainError>
  readonly listEdgesForApi: () => Effect.Effect<
    ReadonlyArray<ApiEdgeItem>,
    DomainError
  >
  readonly patchEdgeMeta: (
    user: SessionUser | null,
    input: PatchEdgeMetaInput,
  ) => Effect.Effect<ApiEdgeItem, DomainError>
  readonly applyNodeProbeStatus: (
    user: SessionUser | null,
    input: ApplyNodeProbeStatusInput,
  ) => Effect.Effect<ApplyNodeProbeStatusResult, DomainError>
  readonly listComponentHistory: (
    componentId: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DomainError>
  readonly listNodeHistoryBySlug: (
    slug: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<ComponentHistoryEntry>, DomainError>
}

export class BlastMeshService extends Context.Service<
  BlastMeshService,
  BlastMeshServiceShape
>()('BlastMeshService') {}

function validateTagStyle(color: string | null, lineWidth: number | null) {
  if (color !== null && !parseHexColor(color)) {
    return Effect.fail(
      new ValidationError({
        message: 'Tag color must be a valid hex color (e.g. #2563eb).',
      }),
    )
  }
  if (
    lineWidth !== null &&
    (!Number.isInteger(lineWidth) || lineWidth < 1 || lineWidth > 5)
  ) {
    return Effect.fail(
      new ValidationError({
        message: 'Line width must be an integer between 1 and 5.',
      }),
    )
  }
  return Effect.void
}

export const BlastMeshServiceLive = Layer.effect(
  BlastMeshService,
  Effect.gen(function* () {
    const repo = yield* BlastMeshRepo

    const filterValidTagsForScope = (
      tagIds: ReadonlyArray<string>,
      scope: TagScope,
    ) =>
      Effect.gen(function* () {
        if (tagIds.length === 0) return [] as Array<string>
        const allTags = yield* repo.listTags()
        const validSet = new Set(
          allTags
            .filter((t) => t.scope === scope && t.computedRule === null)
            .map((t) => t.id),
        )
        const invalid = tagIds.filter((id) => !validSet.has(id))
        if (invalid.length > 0) {
          return yield* new ValidationError({
            message: `Invalid or computed ${scope} tag ID(s): ${invalid.join(', ')}`,
          })
        }
        return Array.from(new Set(tagIds))
      })

    return {
      getMeshSnapshot: (user) =>
        Effect.gen(function* () {
          const tags = yield* repo.listTags()
          const customFields = yield* repo.listCustomFields()
          const components = yield* repo.listComponents()
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const subscriptions = user
            ? yield* repo.listSubscriptionsForUser(user.sub)
            : []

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
          })
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
          })

          return {
            tags,
            customFields,
            components,
            dependencies,
            events,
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
          if (!/^[a-z0-9-]+$/.test(slug)) {
            return yield* new ValidationError({
              message: 'Tag slug must use lowercase letters, digits, and hyphens.',
            })
          }
          yield* validateTagStyle(input.color, input.lineWidth)
          return yield* repo.createTag({
            ...input,
            name,
            slug,
            description: input.description.trim(),
            color: input.color ? input.color.trim().toLowerCase() : null,
          })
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
          return yield* repo.updateTag({
            ...input,
            name,
            description: input.description.trim(),
            color: input.color ? input.color.trim().toLowerCase() : null,
          })
        }),

      deleteTag: (user, id) =>
        Effect.gen(function* () {
          if (!canManageTags(user)) {
            return yield* new ForbiddenError({
              message: 'Only admins and component owners can delete tags.',
            })
          }
          yield* repo.deleteTag(id)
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
          return yield* repo.createCustomField({
            ...input,
            key,
            label,
            options,
          })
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
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'node',
          )
          const created = yield* repo.createComponent({
            ...input,
            slug,
            name: input.name.trim(),
            team: input.team.trim(),
            description: input.description.trim(),
            tagIds: validTagIds,
          })
          const allTags = yield* repo.listTags()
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
          return created
        }),

      setComponentTags: (user, input) =>
        Effect.gen(function* () {
          const component = yield* repo.getComponentById(input.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can edit tags on this component.',
            })
          }
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'node',
          )
          const saved = yield* repo.setComponentTags(
            input.componentId,
            validTagIds,
          )
          const allTags = yield* repo.listTags()
          const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))
          const beforeSlugs = component.tagIds
            .map((id) => tagSlugById.get(id))
            .filter((s): s is string => Boolean(s))
          const afterSlugs = saved
            .map((id) => tagSlugById.get(id))
            .filter((s): s is string => Boolean(s))
          const diff = diffTagSlugs(beforeSlugs, afterSlugs)
          if (diff.added.length > 0 || diff.removed.length > 0) {
            yield* repo.recordComponentHistory({
              componentId: component.id,
              kind: 'tags',
              actor: user?.name ?? 'system',
              tagsAdded: diff.added,
              tagsRemoved: diff.removed,
              fieldChanges: [],
            })
          }
          return saved
        }),

      setComponentCustomFields: (user, input) =>
        Effect.gen(function* () {
          const component = yield* repo.getComponentById(input.componentId)
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Only admins or the owning team can edit custom fields on this component.',
            })
          }
          const saved = yield* repo.setComponentCustomFields(
            input.componentId,
            input.customFields,
          )
          const fieldChanges = diffCustomFields(component.customFields, saved)
          if (fieldChanges.length > 0) {
            yield* repo.recordComponentHistory({
              componentId: component.id,
              kind: 'fields',
              actor: user?.name ?? 'system',
              tagsAdded: [],
              tagsRemoved: [],
              fieldChanges,
            })
          }
          return saved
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
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'dependency',
          )
          return yield* repo.createDependency({
            ...input,
            impactDescription: input.impactDescription.trim(),
            tagIds: validTagIds,
          })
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
          return yield* repo.updateDependency({
            id: input.id,
            type: input.type,
            impactDescription: input.impactDescription.trim(),
          })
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
        }),

      setDependencyTags: (user, input) =>
        Effect.gen(function* () {
          const dep = yield* repo.getDependencyById(input.dependencyId)
          const source = yield* repo.getComponentById(dep.sourceId)
          const target = yield* repo.getComponentById(dep.targetId)
          if (!canManageDependencies(user, source, target)) {
            return yield* new ForbiddenError({
              message:
                'You do not have permission to edit tags on this dependency.',
            })
          }
          const validTagIds = yield* filterValidTagsForScope(
            input.tagIds,
            'dependency',
          )
          return yield* repo.setDependencyTags(input.dependencyId, validTagIds)
        }),

      setDependencyCustomFields: (user, input) =>
        Effect.gen(function* () {
          const dep = yield* repo.getDependencyById(input.dependencyId)
          const source = yield* repo.getComponentById(dep.sourceId)
          const target = yield* repo.getComponentById(dep.targetId)
          if (!canManageDependencies(user, source, target)) {
            return yield* new ForbiddenError({
              message:
                'You do not have permission to edit custom fields on this dependency.',
            })
          }
          return yield* repo.setDependencyCustomFields(
            input.dependencyId,
            input.customFields,
          )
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
          return yield* repo.createEvent(
            {
              ...input,
              title: input.title.trim(),
              description: input.description.trim(),
            },
            user?.name ?? 'unknown',
          )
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
          return yield* repo.updateEventStatus(input.eventId, input.status)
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
          const tags = yield* repo.listTags()
          const customFields = yield* repo.listCustomFields()
          const components = yield* repo.listComponents()
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          return buildGraphExport({
            tags,
            customFields,
            components,
            dependencies,
            events,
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
          return yield* repo.replaceGraph(
            result.graph,
            user?.name ?? 'json-import',
          )
        }),

      listNodesForApi: () =>
        Effect.gen(function* () {
          const tags = yield* repo.listTags()
          const customFieldDefs = yield* repo.listCustomFields()
          const components = yield* repo.listComponents()
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
          })
          const computedFields = evaluateComputedFields({
            components,
            dependencies,
            events,
            tags,
            customFields: customFieldDefs,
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
              return {
                id: c.id,
                slug: c.slug,
                name: c.name,
                team: c.team,
                tags: c.tagIds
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

      getNodeForApi: (slug) =>
        Effect.gen(function* () {
          const normalized = slug.trim().toLowerCase()
          const tags = yield* repo.listTags()
          const customFieldDefs = yield* repo.listCustomFields()
          const components = yield* repo.listComponents()
          const component = components.find((c) => c.slug === normalized)
          if (!component) {
            return yield* new NotFoundError({
              entity: 'Component',
              id: normalized,
            })
          }
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
          })
          const computedFields = evaluateComputedFields({
            components,
            dependencies,
            events,
            tags,
            customFields: customFieldDefs,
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
          return {
            id: component.id,
            slug: component.slug,
            name: component.name,
            team: component.team,
            tags: component.tagIds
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
          const slug = input.slug.trim().toLowerCase()
          const components = yield* repo.listComponents()
          const component = components.find((c) => c.slug === slug)
          if (!component) {
            return yield* new NotFoundError({ entity: 'Component', id: slug })
          }
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Valid API token or owner/admin session is required to update node metadata.',
            })
          }

          const allTags = yield* repo.listTags()
          const nodeTagBySlug = new Map(
            allTags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
          )

          const resolveManualTagId = (rawSlug: string) =>
            Effect.gen(function* () {
              const s = rawSlug.trim().toLowerCase()
              const tag = nodeTagBySlug.get(s)
              if (!tag) {
                return yield* new ValidationError({
                  message: `Unknown node tag "${s}".`,
                })
              }
              if (tag.computedRule !== null) {
                return yield* new ValidationError({
                  message: `Tag "${s}" is computed and cannot be manually assigned.`,
                })
              }
              return tag.id
            })

          let nextTagIds = [...component.tagIds]
          let tagsTouched = false

          if (input.tags !== null) {
            tagsTouched = true
            const resolved: Array<string> = []
            for (const s of input.tags) {
              resolved.push(yield* resolveManualTagId(s))
            }
            nextTagIds = Array.from(new Set(resolved))
          }
          if (input.addTags !== null && input.addTags.length > 0) {
            tagsTouched = true
            for (const s of input.addTags) {
              const id = yield* resolveManualTagId(s)
              if (!nextTagIds.includes(id)) nextTagIds.push(id)
            }
          }
          if (input.removeTags !== null && input.removeTags.length > 0) {
            tagsTouched = true
            const toRemove = new Set(
              input.removeTags
                .map((s) => nodeTagBySlug.get(s.trim().toLowerCase())?.id)
                .filter((id): id is string => Boolean(id)),
            )
            nextTagIds = nextTagIds.filter((id) => !toRemove.has(id))
          }

          if (tagsTouched) {
            yield* repo.setComponentTags(component.id, nextTagIds)
          }

          let nextFieldsMap = component.customFields
          if (input.customFields !== null) {
            const merged: Record<string, string | number | boolean> = {
              ...component.customFields,
            }
            for (const [k, v] of Object.entries(input.customFields)) {
              if (v === null) {
                delete merged[k]
              } else {
                merged[k] = v
              }
            }
            nextFieldsMap = yield* repo.setComponentCustomFields(
              component.id,
              merged,
            )
          }

          const tagSlugLookup = new Map(allTags.map((t) => [t.id, t.slug]))
          const prevTagSlugs = component.tagIds
            .map((id) => tagSlugLookup.get(id))
            .filter((s): s is string => Boolean(s))
          const nextTagSlugs = nextTagIds
            .map((id) => tagSlugLookup.get(id))
            .filter((s): s is string => Boolean(s))
          const tagDiff = diffTagSlugs(prevTagSlugs, nextTagSlugs)
          const fieldChanges = diffCustomFields(
            component.customFields,
            nextFieldsMap,
          )
          if (
            tagDiff.added.length > 0 ||
            tagDiff.removed.length > 0 ||
            fieldChanges.length > 0
          ) {
            yield* repo.recordComponentHistory({
              componentId: component.id,
              kind:
                fieldChanges.length > 0 &&
                tagDiff.added.length === 0 &&
                tagDiff.removed.length === 0
                  ? 'fields'
                  : 'tags',
              actor: user?.name ?? 'api',
              tagsAdded: tagDiff.added,
              tagsRemoved: tagDiff.removed,
              fieldChanges,
            })
          }

          // Recompute fresh API view
          const updatedComponents = yield* repo.listComponents()
          const updated = updatedComponents.find((c) => c.id === component.id)!
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const customFieldDefs = yield* repo.listCustomFields()
          const computedTags = evaluateComputedTags({
            components: updatedComponents,
            dependencies,
            events,
            tags: allTags,
          })
          const computedFields = evaluateComputedFields({
            components: updatedComponents,
            dependencies,
            events,
            tags: allTags,
            customFields: customFieldDefs,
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

      listEdgesForApi: () =>
        Effect.gen(function* () {
          const tags = yield* repo.listTags()
          const components = yield* repo.listComponents()
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags,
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
          const dep = yield* repo.getDependencyById(input.id)
          const source = yield* repo.getComponentById(dep.sourceId)
          const target = yield* repo.getComponentById(dep.targetId)
          if (!canManageDependencies(user, source, target)) {
            return yield* new ForbiddenError({
              message:
                'Valid API token or owner/admin session is required to update edge metadata.',
            })
          }

          const allTags = yield* repo.listTags()
          const depTagBySlug = new Map(
            allTags
              .filter((t) => t.scope === 'dependency')
              .map((t) => [t.slug, t]),
          )

          const resolveManualDepTagId = (rawSlug: string) =>
            Effect.gen(function* () {
              const s = rawSlug.trim().toLowerCase()
              const tag = depTagBySlug.get(s)
              if (!tag) {
                return yield* new ValidationError({
                  message: `Unknown dependency tag "${s}".`,
                })
              }
              if (tag.computedRule !== null) {
                return yield* new ValidationError({
                  message: `Tag "${s}" is computed and cannot be manually assigned.`,
                })
              }
              return tag.id
            })

          let nextTagIds = [...dep.tagIds]
          let tagsTouched = false

          if (input.tags !== null) {
            tagsTouched = true
            const resolved: Array<string> = []
            for (const s of input.tags) {
              resolved.push(yield* resolveManualDepTagId(s))
            }
            nextTagIds = Array.from(new Set(resolved))
          }
          if (input.addTags !== null && input.addTags.length > 0) {
            tagsTouched = true
            for (const s of input.addTags) {
              const id = yield* resolveManualDepTagId(s)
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

          if (tagsTouched) {
            yield* repo.setDependencyTags(dep.id, nextTagIds)
          }

          let nextCustomFields = dep.customFields
          if (input.customFields !== null) {
            const merged: Record<string, string | number | boolean> = {
              ...dep.customFields,
            }
            for (const [k, v] of Object.entries(input.customFields)) {
              if (v === null) {
                delete merged[k]
              } else {
                merged[k] = v
              }
            }
            nextCustomFields = yield* repo.setDependencyCustomFields(
              dep.id,
              merged,
            )
          }

          const components = yield* repo.listComponents()
          const dependencies = yield* repo.listDependencies()
          const events = yield* repo.listEvents()
          const computedTags = evaluateComputedTags({
            components,
            dependencies,
            events,
            tags: allTags,
          })
          const tagSlugById = new Map(allTags.map((t) => [t.id, t.slug]))

          return {
            id: dep.id,
            source: source.slug,
            target: target.slug,
            type: dep.type,
            impactDescription: dep.impactDescription,
            tags: nextTagIds
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            computedTags: (computedTags.depTagIdsByDependency[dep.id] ?? [])
              .map((id) => tagSlugById.get(id))
              .filter((s): s is string => Boolean(s))
              .sort(),
            customFields: nextCustomFields,
          }
        }),

      applyNodeProbeStatus: (user, input) =>
        Effect.gen(function* () {
          const slug = input.slug.trim().toLowerCase()
          const statusTagSlug = input.statusTag.trim().toLowerCase()
          if (!/^[a-z0-9-]+$/.test(statusTagSlug)) {
            return yield* new ValidationError({
              message:
                'statusTag must use lowercase letters, digits, and hyphens.',
            })
          }

          const components = yield* repo.listComponents()
          const component = components.find((c) => c.slug === slug)
          if (!component) {
            return yield* new NotFoundError({ entity: 'Component', id: slug })
          }
          if (!canManageComponent(user, component)) {
            return yield* new ForbiddenError({
              message:
                'Valid API token or owner/admin session is required to update node probe status.',
            })
          }

          const allTags = yield* repo.listTags()
          const nodeTagBySlug = new Map(
            allTags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
          )
          let targetTag = nodeTagBySlug.get(statusTagSlug)

          if (!targetTag) {
            if (!input.autoCreateTag) {
              return yield* new NotFoundError({
                entity: 'NodeTag',
                id: statusTagSlug,
              })
            }
            yield* validateTagStyle(
              input.autoCreateTag.color,
              input.autoCreateTag.lineWidth,
            )
            targetTag = yield* repo.createTag({
              scope: 'node',
              slug: statusTagSlug,
              name: input.autoCreateTag.name.trim() || statusTagSlug,
              description: input.autoCreateTag.description.trim(),
              color: input.autoCreateTag.color
                ? input.autoCreateTag.color.trim().toLowerCase()
                : null,
              lineWidth: input.autoCreateTag.lineWidth,
              lineStyle: input.autoCreateTag.lineStyle,
              animationType: null,
              computedRule: null,
            })
            nodeTagBySlug.set(targetTag.slug, targetTag)
          } else if (targetTag.computedRule !== null) {
            return yield* new ValidationError({
              message: `Tag "${statusTagSlug}" is a computed tag and cannot be assigned by a probe.`,
            })
          }

          const managedSlugs = new Set(
            input.managedTags.map((s) => s.trim().toLowerCase()),
          )
          managedSlugs.add(statusTagSlug)

          const managedTagIds = new Set<string>()
          for (const managedSlug of managedSlugs) {
            const found = nodeTagBySlug.get(managedSlug)
            if (found) managedTagIds.add(found.id)
          }

          const preservedTagIds = component.tagIds.filter(
            (id) => !managedTagIds.has(id),
          )
          const nextTagIds = Array.from(
            new Set([...preservedTagIds, targetTag.id]),
          )
          const prevSorted = [...new Set(component.tagIds)].sort().join(',')
          const nextSorted = [...nextTagIds].sort().join(',')
          const tagChanged = prevSorted !== nextSorted

          if (tagChanged) {
            yield* repo.setComponentTags(component.id, nextTagIds)
          }

          let nextCustomFields: CustomFieldsMap = component.customFields
          if (input.customFields) {
            const merged: Record<string, string | number | boolean> = {
              ...component.customFields,
            }
            for (const [k, v] of Object.entries(input.customFields)) {
              if (v === null) {
                delete merged[k]
              } else {
                merged[k] = v
              }
            }
            nextCustomFields = yield* repo.setComponentCustomFields(
              component.id,
              merged,
            )
          }

          const tagSlugById = new Map<string, string>()
          for (const t of nodeTagBySlug.values()) {
            tagSlugById.set(t.id, t.slug)
          }

          const beforeSlugs = component.tagIds
            .map((id) => tagSlugById.get(id))
            .filter((s): s is string => Boolean(s))
          const afterSlugs = nextTagIds
            .map((id) => tagSlugById.get(id))
            .filter((s): s is string => Boolean(s))
            .sort()
          const tagDiff = diffTagSlugs(beforeSlugs, afterSlugs)
          const fieldChanges = diffCustomFields(
            component.customFields,
            nextCustomFields,
          )
          const recent = yield* repo.listComponentHistory(component.id, 1)
          const lastRecordedAtIso = recent[0]?.createdAt ?? null
          if (
            shouldRecordProbeHistory({
              tagChanged,
              fieldChanges,
              lastRecordedAtIso,
            })
          ) {
            yield* repo.recordComponentHistory({
              componentId: component.id,
              kind: 'probe',
              actor: user?.name ?? 'probe',
              tagsAdded: tagDiff.added,
              tagsRemoved: tagDiff.removed,
              fieldChanges,
            })
          }

          return {
            componentId: component.id,
            slug: component.slug,
            statusTag: targetTag.slug,
            tagChanged,
            tags: afterSlugs,
            customFields: nextCustomFields,
          }
        }),

      listComponentHistory: (componentId, limit = 100) =>
        Effect.gen(function* () {
          yield* repo.getComponentById(componentId)
          return yield* repo.listComponentHistory(componentId, limit)
        }),

      listNodeHistoryBySlug: (slug, limit = 100) =>
        Effect.gen(function* () {
          const normalized = slug.trim().toLowerCase()
          const components = yield* repo.listComponents()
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
  }),
)
