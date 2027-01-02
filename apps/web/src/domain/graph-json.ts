import { Schema } from 'effect'
import { defaultAlertLevel } from './alert-tags'
import { isValidCustomFieldKey } from './field-groups'
import {
  DEFAULT_DEPENDENCY_IMPACT,
  impactToLegacyType,
  resolveDependencyImpactInput,
} from './impact'
import {
  GraphExportV1Schema,
  type ComponentItem,
  type CustomFieldDef,
  type DependencyItem,
  type DowntimeEventItem,
  type GraphExportV1,
  type TagItem,
  type TagScheduleItem,
} from './schema'
import { parseHexColor } from './tag-style'

export interface BuildGraphExportInput {
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly components: ReadonlyArray<ComponentItem>
  readonly dependencies: ReadonlyArray<DependencyItem>
  readonly events: ReadonlyArray<DowntimeEventItem>
  readonly tagSchedules?: ReadonlyArray<TagScheduleItem>
  readonly includeEvents?: boolean
}

export function buildGraphExport(input: BuildGraphExportInput): GraphExportV1 {
  const tagById = new Map(input.tags.map((t) => [t.id, t]))
  const compById = new Map(input.components.map((c) => [c.id, c]))

  const tags = [...input.tags]
    .sort((a, b) =>
      a.scope === b.scope
        ? a.slug.localeCompare(b.slug)
        : a.scope.localeCompare(b.scope),
    )
    .map((t) => ({
      scope: t.scope,
      slug: t.slug,
      name: t.name,
      description: t.description,
      color: t.color,
      lineWidth: t.lineWidth,
      lineStyle: t.lineStyle,
      animationType: t.animationType,
      computedRule: t.computedRule,
      alertLevel: t.alertLevel,
    }))

  const customFields = [...input.customFields]
    .sort((a, b) =>
      a.scope === b.scope
        ? a.key.localeCompare(b.key)
        : a.scope.localeCompare(b.scope),
    )
    .map((f) => ({
      scope: f.scope,
      key: f.key,
      label: f.label,
      fieldType: f.fieldType,
      options: [...f.options],
      showOnGraph: f.showOnGraph,
      computedRule: f.computedRule,
    }))

  const components = [...input.components]
    .sort((a, b) => a.slug.localeCompare(b.slug))
    .map((c) => ({
      slug: c.slug,
      name: c.name,
      team: c.team,
      ownerGroup: c.ownerGroup,
      description: c.description,
      tier: c.tier,
      tags: c.tagIds
        .map((id) => tagById.get(id))
        .filter((t): t is TagItem => Boolean(t && t.computedRule === null))
        .map((t) => t.slug)
        .sort(),
      customFields: { ...c.customFields },
    }))

  const dependencies = input.dependencies
    .map((d) => {
      const source = compById.get(d.sourceId)?.slug
      const target = compById.get(d.targetId)?.slug
      if (!source || !target) return null
      return {
        source,
        target,
        impact: d.impact,
        // @deprecated since 0.4.0, remove in 0.6.0: use impact
        type: impactToLegacyType(d.impact),
        impactDescription: d.impactDescription,
        tags: d.tagIds
          .map((id) => tagById.get(id))
          .filter((t): t is TagItem => Boolean(t && t.computedRule === null))
          .map((t) => t.slug)
          .sort(),
        customFields: { ...d.customFields },
      }
    })
    .filter((d): d is NonNullable<typeof d> => d !== null)
    .sort((a, b) =>
      a.source !== b.source
        ? a.source.localeCompare(b.source)
        : a.target !== b.target
          ? a.target.localeCompare(b.target)
          : a.impact.localeCompare(b.impact),
    )

  const includeEvents = input.includeEvents ?? true
  const events = includeEvents
    ? input.events
        .map((e) => {
          const component = compById.get(e.componentId)?.slug
          if (!component) return null
          return {
            component,
            kind: e.kind,
            status: e.status,
            title: e.title,
            description: e.description,
            startsAt: e.startsAt,
            endsAt: e.endsAt,
            externalSource: e.externalSource,
            externalRef: e.externalRef,
          }
        })
        .filter((e): e is NonNullable<typeof e> => e !== null)
    : null

  const tagSchedules =
    includeEvents && input.tagSchedules
      ? input.tagSchedules
          .map((s) => {
            const component = compById.get(s.componentId)?.slug
            const tag = tagById.get(s.tagId)?.slug
            if (!component || !tag) return null
            return {
              component,
              tag,
              title: s.title,
              description: s.description,
              startsAt: s.startsAt,
              endsAt: s.endsAt,
              externalRef: s.externalRef,
              ...(s.cancelledAt ? { cancelledAt: s.cancelledAt } : {}),
            }
          })
          .filter((s): s is NonNullable<typeof s> => s !== null)
      : undefined

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    tags,
    customFields,
    components,
    dependencies,
    events,
    ...(tagSchedules && tagSchedules.length > 0 ? { tagSchedules } : {}),
  }
}

export type ParseGraphJsonResult =
  | { readonly ok: true; readonly graph: GraphExportV1 }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> }

function asRecord(val: unknown): Record<string, unknown> | null {
  if (typeof val !== 'object' || val === null || Array.isArray(val)) return null
  return val as Record<string, unknown>
}

/**
 * Fill in sensible defaults for optional hand-edited fields before strict schema decode
 * so humans editing exported JSON don't have to type boilerplate nulls/empty objects.
 */
function normalizeRawGraphPayload(
  raw: unknown,
  impactErrors: Array<string>,
): unknown {
  const root = asRecord(raw)
  if (!root) return raw

  const normalizeTag = (item: unknown): unknown => {
    const r = asRecord(item)
    if (!r) return item
    return {
      scope: r.scope,
      slug: typeof r.slug === 'string' ? r.slug.trim().toLowerCase() : r.slug,
      name: typeof r.name === 'string' ? r.name.trim() : r.name,
      description:
        typeof r.description === 'string' ? r.description.trim() : '',
      color:
        typeof r.color === 'string' && r.color.trim()
          ? r.color.trim().toLowerCase()
          : null,
      lineWidth: r.lineWidth ?? null,
      lineStyle: r.lineStyle ?? null,
      animationType: r.animationType ?? null,
      computedRule: r.computedRule ?? null,
      // Exports from before tags had levels must not silence outages.
      alertLevel:
        r.alertLevel === undefined && r.scope === 'node' && typeof r.slug === 'string'
          ? defaultAlertLevel(r.slug.trim().toLowerCase())
          : (r.alertLevel ?? null),
    }
  }

  const normalizeCustomField = (item: unknown): unknown => {
    const r = asRecord(item)
    if (!r) return item
    return {
      scope: r.scope,
      key: typeof r.key === 'string' ? r.key.trim().toLowerCase() : r.key,
      label: typeof r.label === 'string' ? r.label.trim() : r.label,
      fieldType: r.fieldType ?? 'text',
      options: Array.isArray(r.options) ? r.options : [],
      showOnGraph: r.showOnGraph ?? false,
      computedRule: r.computedRule ?? null,
    }
  }

  const normalizeComponent = (item: unknown): unknown => {
    const r = asRecord(item)
    if (!r) return item
    return {
      slug: typeof r.slug === 'string' ? r.slug.trim().toLowerCase() : r.slug,
      name: typeof r.name === 'string' ? r.name.trim() : r.name,
      team: typeof r.team === 'string' ? r.team.trim() : r.team,
      ownerGroup:
        typeof r.ownerGroup === 'string' && r.ownerGroup.trim()
          ? r.ownerGroup.trim()
          : null,
      description:
        typeof r.description === 'string' ? r.description.trim() : '',
      tier: r.tier ?? 1,
      tags: Array.isArray(r.tags) ? r.tags : [],
      customFields: r.customFields ?? {},
    }
  }

  const normalizeDependency = (item: unknown, idx: number): unknown => {
    const r = asRecord(item)
    if (!r) return item
    const resolved = resolveDependencyImpactInput(
      { impact: r.impact, type: r.type },
      {
        context: 'graph import',
        defaultImpact: DEFAULT_DEPENDENCY_IMPACT,
      },
    )
    if (!resolved.ok) {
      impactErrors.push(`Dependency #${idx + 1}: ${resolved.error}`)
    }
    const impact = resolved.ok ? resolved.impact : DEFAULT_DEPENDENCY_IMPACT
    return {
      source:
        typeof r.source === 'string' ? r.source.trim().toLowerCase() : r.source,
      target:
        typeof r.target === 'string' ? r.target.trim().toLowerCase() : r.target,
      impact,
      // @deprecated since 0.4.0, remove in 0.6.0: use impact
      type: impactToLegacyType(impact),
      impactDescription:
        typeof r.impactDescription === 'string'
          ? r.impactDescription.trim()
          : '',
      tags: Array.isArray(r.tags) ? r.tags : [],
      customFields: r.customFields ?? {},
    }
  }

  const normalizeEvent = (item: unknown): unknown => {
    const r = asRecord(item)
    if (!r) return item
    return {
      component:
        typeof r.component === 'string'
          ? r.component.trim().toLowerCase()
          : r.component,
      kind: r.kind,
      status: r.status,
      title: typeof r.title === 'string' ? r.title.trim() : r.title,
      description:
        typeof r.description === 'string' ? r.description.trim() : '',
      startsAt: r.startsAt,
      endsAt: r.endsAt ?? null,
      externalSource: r.externalSource ?? null,
      externalRef: r.externalRef ?? null,
    }
  }

  const normalizeTagSchedule = (item: unknown): unknown => {
    const r = asRecord(item)
    if (!r) return item
    return {
      component:
        typeof r.component === 'string'
          ? r.component.trim().toLowerCase()
          : r.component,
      tag: typeof r.tag === 'string' ? r.tag.trim().toLowerCase() : r.tag,
      title: typeof r.title === 'string' ? r.title.trim() : r.title,
      description:
        typeof r.description === 'string' ? r.description.trim() : '',
      startsAt: r.startsAt,
      endsAt: r.endsAt,
      externalRef: r.externalRef ?? null,
      ...(r.cancelledAt !== undefined ? { cancelledAt: r.cancelledAt } : {}),
    }
  }

  return {
    version: root.version ?? 1,
    exportedAt:
      typeof root.exportedAt === 'string'
        ? root.exportedAt
        : new Date().toISOString(),
    tags: Array.isArray(root.tags) ? root.tags.map(normalizeTag) : root.tags ?? [],
    customFields: Array.isArray(root.customFields)
      ? root.customFields.map(normalizeCustomField)
      : root.customFields ?? [],
    components: Array.isArray(root.components)
      ? root.components.map(normalizeComponent)
      : root.components,
    dependencies: Array.isArray(root.dependencies)
      ? root.dependencies.map(normalizeDependency)
      : root.dependencies ?? [],
    events:
      root.events === undefined || root.events === null
        ? null
        : Array.isArray(root.events)
          ? root.events.map(normalizeEvent)
          : root.events,
    ...(root.tagSchedules !== undefined
      ? {
          tagSchedules: Array.isArray(root.tagSchedules)
            ? root.tagSchedules.map(normalizeTagSchedule)
            : root.tagSchedules,
        }
      : {}),
  }
}

export function parseAndValidateGraphJson(rawJson: string): ParseGraphJsonResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Invalid JSON syntax: ${err instanceof Error ? err.message : 'could not parse input'}`,
      ],
    }
  }

  const impactErrors: Array<string> = []
  const normalized = normalizeRawGraphPayload(parsed, impactErrors)
  if (impactErrors.length > 0) {
    return { ok: false, errors: impactErrors }
  }

  let graph: GraphExportV1
  try {
    graph = Schema.decodeUnknownSync(GraphExportV1Schema)(normalized)
  } catch (err) {
    return {
      ok: false,
      errors: [
        `Schema validation failed: ${err instanceof Error ? err.message : String(err)}`,
      ],
    }
  }

  const errors: Array<string> = []

  // Validate tags
  const nodeTagMap = new Map<string, GraphExportV1['tags'][number]>()
  const depTagMap = new Map<string, GraphExportV1['tags'][number]>()

  for (const tag of graph.tags) {
    if (!tag.name) {
      errors.push(`Tag "${tag.slug}" must have a non-empty name.`)
    }
    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(tag.slug)) {
      errors.push(
        `Tag slug "${tag.slug}" must use lowercase letters, digits, hyphens, and optional dot prefixes.`,
      )
    }
    if (tag.color !== null && !parseHexColor(tag.color)) {
      errors.push(
        `Tag "${tag.slug}" has invalid color "${tag.color}" (expected hex like #2563eb).`,
      )
    }
    if (
      tag.lineWidth !== null &&
      (!Number.isInteger(tag.lineWidth) || tag.lineWidth < 1 || tag.lineWidth > 5)
    ) {
      errors.push(
        `Tag "${tag.slug}" lineWidth must be an integer between 1 and 5.`,
      )
    }
    if (tag.computedRule) {
      const r = tag.computedRule
      if (r.minDistance < 0 || r.maxDistance > 20 || r.minDistance > r.maxDistance) {
        errors.push(
          `Computed tag "${tag.slug}" distance bounds must satisfy 0 <= minDistance <= maxDistance <= 20.`,
        )
      }
    }
    const targetMap = tag.scope === 'node' ? nodeTagMap : depTagMap
    if (targetMap.has(tag.slug)) {
      errors.push(`Duplicate ${tag.scope} tag slug "${tag.slug}".`)
    } else {
      targetMap.set(tag.slug, tag)
    }
  }

  // Validate custom fields
  const seenFields = new Set<string>()
  for (const field of graph.customFields) {
    if (!field.label) {
      errors.push(`Custom field "${field.key}" must have a non-empty label.`)
    }
    if (!isValidCustomFieldKey(field.key)) {
      errors.push(
        `Custom field key "${field.key}" must use lowercase letters, digits, underscores, and optional dot-separated prefixes (e.g. probe.http.url).`,
      )
    }
    const uniqKey = `${field.scope}:${field.key}`
    if (seenFields.has(uniqKey)) {
      errors.push(`Duplicate ${field.scope} custom field "${field.key}".`)
    } else {
      seenFields.add(uniqKey)
    }
    if (field.fieldType === 'select' && field.options.length === 0) {
      errors.push(`Select custom field "${field.key}" requires at least one option.`)
    }
    if (field.computedRule && field.scope !== 'node') {
      errors.push(`Computed custom field "${field.key}" is only supported on nodes.`)
    }
    if (
      field.computedRule &&
      (field.computedRule.maxDistance < 0 || field.computedRule.maxDistance > 20)
    ) {
      errors.push(
        `Computed custom field "${field.key}" maxDistance must be between 0 and 20.`,
      )
    }
  }

  // Validate components
  const compSlugs = new Set<string>()
  for (const comp of graph.components) {
    if (!/^[a-z0-9-]+$/.test(comp.slug)) {
      errors.push(
        `Component slug "${comp.slug}" must use lowercase letters, digits, and hyphens.`,
      )
    }
    if (!comp.name || !comp.team) {
      errors.push(`Component "${comp.slug}" requires both name and team.`)
    }
    if (compSlugs.has(comp.slug)) {
      errors.push(`Duplicate component slug "${comp.slug}".`)
    } else {
      compSlugs.add(comp.slug)
    }
    for (const tagSlug of comp.tags) {
      const tag = nodeTagMap.get(tagSlug)
      if (!tag) {
        errors.push(
          `Component "${comp.slug}" references unknown node tag "${tagSlug}".`,
        )
      } else if (tag.computedRule !== null) {
        errors.push(
          `Component "${comp.slug}" cannot manually assign computed tag "${tagSlug}".`,
        )
      }
    }
  }

  // Validate dependencies
  for (let i = 0; i < graph.dependencies.length; i++) {
    const dep = graph.dependencies[i]!
    if (!compSlugs.has(dep.source)) {
      errors.push(
        `Dependency #${i + 1}: unknown source component "${dep.source}".`,
      )
    }
    if (!compSlugs.has(dep.target)) {
      errors.push(
        `Dependency #${i + 1}: unknown target component "${dep.target}".`,
      )
    }
    if (dep.source === dep.target) {
      errors.push(
        `Dependency #${i + 1}: component "${dep.source}" cannot depend on itself.`,
      )
    }
    for (const tagSlug of dep.tags) {
      const tag = depTagMap.get(tagSlug)
      if (!tag) {
        errors.push(
          `Dependency "${dep.source} -> ${dep.target}" references unknown dependency tag "${tagSlug}".`,
        )
      } else if (tag.computedRule !== null) {
        errors.push(
          `Dependency "${dep.source} -> ${dep.target}" cannot manually assign computed tag "${tagSlug}".`,
        )
      }
    }
  }

  // Validate events (when provided)
  if (graph.events !== null) {
    for (let i = 0; i < graph.events.length; i++) {
      const evt = graph.events[i]!
      if (!compSlugs.has(evt.component)) {
        errors.push(
          `Event #${i + 1} ("${evt.title}"): unknown component "${evt.component}".`,
        )
      }
      if (!evt.title) {
        errors.push(`Event #${i + 1} must have a non-empty title.`)
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return { ok: true, graph }
}
