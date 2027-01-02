import { useState } from 'react'
import {
  createFileRoute,
  stripSearchParams,
  useRouter,
} from '@tanstack/react-router'
import { Bell, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import { AppVersion } from '@/components/AppVersion'
import { RetentionCard } from '@/components/history/RetentionCard'
import { GraphJsonDialog } from '@/components/GraphJsonDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { groupFieldsByPrefix } from '@/domain/field-groups'
import {
  DEPENDENCY_IMPACTS,
  DEPENDENCY_IMPACT_META,
  type DependencyImpact,
} from '@/domain/impact'
import { formatMinutesCompact } from '@/domain/tag-schedules'
import {
  GRAPH_SEARCH_DEFAULTS,
  TAG_ANIMATION_META,
  TAG_LINE_STYLE_META,
  graphSearchValidator,
  type ComputedFieldRule,
  type ComputedRuleSourceKind,
  type CustomFieldDef,
  type CustomFieldType,
  type TagAnimationType,
  type TagComputedRule,
  type TagItem,
  type TagLineStyle,
  type TagScope,
} from '@/domain/schema'
import {
  ALERT_SEVERITIES,
  parseSeverity,
  SEVERITY_LABELS,
  type AlertSeverity,
} from '@/domain/severity'
import {
  createCustomFieldFn,
  createTagFn,
  deleteCustomFieldFn,
  deleteTagFn,
  getMeshSnapshotFn,
  getSessionInfoFn,
  updateCustomFieldFn,
  updateTagFn,
} from '@/server/functions'
import { canManageTags } from '@/server/rbac'

const COLOR_SWATCHES = [
  '#2563eb',
  '#0891b2',
  '#16a34a',
  '#d97706',
  '#e11d48',
  '#9333ea',
  '#db2777',
  '#475569',
] as const

export const Route = createFileRoute('/settings')({
  validateSearch: graphSearchValidator,
  search: {
    middlewares: [stripSearchParams(GRAPH_SEARCH_DEFAULTS)],
  },
  loaderDeps: ({ search }) => ({ graph: search.graph }),
  loader: async ({ deps }) => {
    const [snapshot, session] = await Promise.all([
      getMeshSnapshotFn({ data: { graph: deps.graph } }),
      getSessionInfoFn(),
    ])
    return { snapshot, session }
  },
  pendingComponent: SettingsPending,
  component: SettingsPage,
})

function SettingsPending() {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-6">
      <Skeleton className="h-9 w-56" />
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-64 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    </div>
  )
}

function TagStylePreview({ tag }: { readonly tag: Pick<TagItem, 'scope' | 'color' | 'lineWidth' | 'lineStyle' | 'animationType'> }) {
  const strokeColor = tag.color ?? 'var(--muted-foreground)'
  const width = tag.lineWidth ?? 2
  const style = tag.lineStyle ?? 'solid'

  if (tag.scope === 'node') {
    return (
      <div
        className="flex h-8 w-24 items-center justify-center rounded-md bg-card text-[10px] font-medium text-muted-foreground"
        style={{
          borderColor: strokeColor,
          borderWidth: `${Math.max(1, width)}px`,
          borderStyle: style,
        }}
      >
        Node
      </div>
    )
  }

  const dasharray =
    style === 'dashed'
      ? '7 4'
      : style === 'dotted'
        ? '2 4'
        : tag.animationType === 'flow' || tag.animationType === 'marching'
          ? '6 4'
          : undefined

  const animClass =
    tag.animationType === 'flow'
      ? 'blastmesh-edge-tag-flow'
      : tag.animationType === 'marching'
        ? 'blastmesh-edge-tag-marching'
        : tag.animationType === 'pulse'
          ? 'blastmesh-edge-tag-pulse'
          : undefined

  return (
    <svg
      width="96"
      height="24"
      viewBox="0 0 96 24"
      className="shrink-0 overflow-visible"
      aria-hidden="true"
    >
      {style === 'double' ? (
        <>
          <line
            x1="4"
            y1="9"
            x2="82"
            y2="9"
            stroke={strokeColor}
            strokeWidth={Math.max(1.25, width * 0.55)}
            className={animClass}
          />
          <line
            x1="4"
            y1="15"
            x2="82"
            y2="15"
            stroke={strokeColor}
            strokeWidth={Math.max(1.25, width * 0.55)}
            className={animClass}
          />
        </>
      ) : (
        <line
          x1="4"
          y1="12"
          x2="82"
          y2="12"
          stroke={strokeColor}
          strokeWidth={width}
          strokeDasharray={dasharray}
          strokeLinecap="round"
          className={animClass}
        />
      )}
      <polygon points="80,7 92,12 80,17 83,12" fill={strokeColor} />
      {tag.animationType === 'beam' && (
        <circle r="3" cy="12" fill={strokeColor} className="motion-reduce:hidden">
          <animate
            attributeName="cx"
            from="6"
            to="82"
            dur="1.4s"
            repeatCount="indefinite"
          />
        </circle>
      )}
    </svg>
  )
}

interface TagFormState {
  readonly id: string | null
  readonly scope: TagScope
  readonly name: string
  readonly slug: string
  readonly description: string
  readonly useColor: boolean
  readonly color: string
  readonly useLineWidth: boolean
  readonly lineWidth: number
  readonly useLineStyle: boolean
  readonly lineStyle: TagLineStyle
  readonly useAnimation: boolean
  readonly animationType: TagAnimationType
  readonly alertLevel: AlertSeverity | null
  readonly isComputed: boolean
  readonly sourceKind: ComputedRuleSourceKind
  readonly sourceKey: string
  readonly sourceEquals: string
  readonly leadTimeMinutes: number
  readonly direction: 'downstream' | 'upstream'
  readonly allowedDepTags: string
  readonly allowedImpacts: ReadonlyArray<DependencyImpact>
  readonly tagWeightsText: string
  readonly minDistance: number
  readonly maxDistance: number
  readonly flagAsAlert: boolean
}

function emptyForm(scope: TagScope): TagFormState {
  return {
    id: null,
    scope,
    name: '',
    slug: '',
    description: '',
    useColor: true,
    color: '#2563eb',
    useLineWidth: false,
    lineWidth: 2,
    useLineStyle: false,
    lineStyle: 'solid',
    useAnimation: false,
    animationType: 'flow',
    alertLevel: null,
    isComputed: false,
    sourceKind: 'active_outage',
    sourceKey: '',
    sourceEquals: '',
    leadTimeMinutes: 60,
    direction: 'downstream',
    allowedDepTags: '',
    allowedImpacts: [],
    tagWeightsText: 'async-queue=2',
    minDistance: 1,
    maxDistance: 1,
    flagAsAlert: false,
  }
}

function formFromTag(tag: TagItem): TagFormState {
  const rule = tag.computedRule
  const weightsStr = rule
    ? Object.entries(rule.depTagWeights)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
    : 'async-queue=2'
  return {
    id: tag.id,
    scope: tag.scope,
    name: tag.name,
    slug: tag.slug,
    description: tag.description,
    useColor: tag.color !== null,
    color: tag.color ?? '#2563eb',
    useLineWidth: tag.lineWidth !== null,
    lineWidth: tag.lineWidth ?? 2,
    useLineStyle: tag.lineStyle !== null,
    lineStyle: tag.lineStyle ?? 'solid',
    useAnimation: tag.animationType !== null,
    animationType: tag.animationType ?? 'flow',
    alertLevel: tag.alertLevel,
    isComputed: rule !== null,
    sourceKind: rule?.source.kind ?? 'active_outage',
    sourceKey: rule?.source.key ?? '',
    sourceEquals: rule?.source.equals ?? '',
    leadTimeMinutes: rule?.source.leadTimeMinutes ?? 60,
    direction: rule?.direction ?? 'downstream',
    allowedDepTags: rule?.allowedDepTagSlugs.join(', ') ?? '',
    allowedImpacts: rule?.allowedImpacts ?? [],
    tagWeightsText: weightsStr,
    minDistance: rule?.minDistance ?? 1,
    maxDistance: rule?.maxDistance ?? 1,
    flagAsAlert: rule?.flagAsAlert ?? false,
  }
}

function SettingsPage() {
  const { snapshot, session } = Route.useLoaderData()
  const router = useRouter()
  const editable = canManageTags(session.user)

  const nodeTags = snapshot.tags.filter((t) => t.scope === 'node')
  const depTags = snapshot.tags.filter((t) => t.scope === 'dependency')
  const nodeFields = snapshot.customFields.filter((f) => f.scope === 'node')
  const depFields = snapshot.customFields.filter((f) => f.scope === 'dependency')

  const [dialogOpen, setDialogOpen] = useState(false)
  const [form, setForm] = useState<TagFormState>(emptyForm('dependency'))
  const [cfDialogOpen, setCfDialogOpen] = useState(false)
  const [cfScope, setCfScope] = useState<TagScope>('node')
  const [cfLabel, setCfLabel] = useState('')
  const [cfKey, setCfKey] = useState('')
  const [cfType, setCfType] = useState<CustomFieldType>('text')
  const [cfOptions, setCfOptions] = useState('')
  const [cfShowOnGraph, setCfShowOnGraph] = useState(false)
  const [cfIsComputed, setCfIsComputed] = useState(false)
  const [cfSourceKind, setCfSourceKind] =
    useState<ComputedRuleSourceKind>('active_outage')
  const [cfSourceKey, setCfSourceKey] = useState('')
  const [cfSourceEquals, setCfSourceEquals] = useState('')
  const [cfLeadTimeMinutes, setCfLeadTimeMinutes] = useState(60)
  const [cfDirection, setCfDirection] = useState<'downstream' | 'upstream'>(
    'downstream',
  )
  const [cfAllowedDepTags, setCfAllowedDepTags] = useState('')
  const [cfAllowedImpacts, setCfAllowedImpacts] = useState<Array<DependencyImpact>>([])
  const [cfTagWeightsText, setCfTagWeightsText] = useState('async-queue=2')
  const [cfMaxDistance, setCfMaxDistance] = useState(3)
  const [cfOutputMode, setCfOutputMode] = useState<'distance' | 'bands'>(
    'bands',
  )
  const [cfBandsText, setCfBandsText] = useState(
    '0=Source Outage, 1=Direct Impact, 2=Partly down, 3=Indirect',
  )
  const [cfFlagAsAlert, setCfFlagAsAlert] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function openCreateField(scope: TagScope) {
    setCfScope(scope)
    setCfLabel('')
    setCfKey('')
    setCfType('text')
    setCfOptions('')
    setCfShowOnGraph(false)
    setCfIsComputed(false)
    setCfSourceKind('active_outage')
    setCfSourceKey('')
    setCfSourceEquals('')
    setCfDirection('downstream')
    setCfAllowedDepTags('')
    setCfAllowedImpacts([])
    setCfTagWeightsText('async-queue=2')
    setCfMaxDistance(3)
    setCfOutputMode('bands')
    setCfBandsText('0=Source Outage, 1=Direct Impact, 2=Partly down, 3=Indirect')
    setCfFlagAsAlert(true)
    setError(null)
    setCfDialogOpen(true)
  }

  async function handleCreateField(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const key =
        cfKey.trim().toLowerCase() ||
        cfLabel
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9.]+/g, '_')
          .replace(/(^[_.]+|[_.]+$)/g, '')

      let computedRule: ComputedFieldRule | null = null
      if (cfScope === 'node' && cfIsComputed) {
        const depTagWeights: Record<string, number> = {}
        for (const pair of cfTagWeightsText.split(',')) {
          const [k, v] = pair.split('=').map((s) => s.trim())
          const num = Number(v)
          if (k && Number.isFinite(num) && num > 0) {
            depTagWeights[k] = num
          }
        }
        const bands = cfBandsText
          .split(',')
          .map((item) => {
            const idx = item.indexOf('=')
            if (idx === -1) return null
            const maxDistance = Number(item.slice(0, idx).trim())
            const value = item.slice(idx + 1).trim()
            if (!Number.isFinite(maxDistance) || !value) return null
            return { maxDistance, value }
          })
          .filter(
            (b): b is { maxDistance: number; value: string } => b !== null,
          )

        computedRule = {
          source: {
            kind: cfSourceKind,
            key:
              cfSourceKind === 'node_tag' ||
              cfSourceKind === 'custom_field' ||
              cfSourceKind === 'scheduled_tag'
                ? cfSourceKey.trim() || null
                : null,
            equals:
              cfSourceKind === 'custom_field'
                ? cfSourceEquals.trim() || null
                : null,
            ...(cfSourceKind === 'scheduled_tag'
              ? { leadTimeMinutes: Math.max(0, Math.round(cfLeadTimeMinutes)) }
              : {}),
          },
          direction: cfDirection,
          allowedDepTagSlugs: cfAllowedDepTags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          ...(cfAllowedImpacts.length > 0
            ? { allowedImpacts: cfAllowedImpacts }
            : {}),
          depTagWeights,
          maxDistance: cfMaxDistance,
          outputMode: cfOutputMode,
          bands,
          fallbackValue: null,
          flagAsAlert: cfFlagAsAlert,
        }
      }

      await createCustomFieldFn({
        data: {
          scope: cfScope,
          key,
          label: cfLabel,
          fieldType:
            computedRule && computedRule.outputMode === 'distance'
              ? 'number'
              : cfType,
          options:
            cfType === 'select' && !computedRule
              ? cfOptions
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
          showOnGraph: cfShowOnGraph,
          computedRule,
        },
      })
      setCfDialogOpen(false)
      await router.invalidate()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create custom field.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleFieldOnGraph(
    field: CustomFieldDef,
    nextShowOnGraph: boolean,
  ) {
    setBusy(true)
    setError(null)
    try {
      await updateCustomFieldFn({
        data: { id: field.id, showOnGraph: nextShowOnGraph },
      })
      await router.invalidate()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update custom field.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteField(field: CustomFieldDef) {
    setBusy(true)
    setError(null)
    try {
      await deleteCustomFieldFn({ data: { id: field.id } })
      await router.invalidate()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete custom field.',
      )
    } finally {
      setBusy(false)
    }
  }

  function openCreate(scope: TagScope) {
    setForm(emptyForm(scope))
    setError(null)
    setDialogOpen(true)
  }

  function openEdit(tag: TagItem) {
    setForm(formFromTag(tag))
    setError(null)
    setDialogOpen(true)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      let computedRule: TagComputedRule | null = null
      if (form.isComputed) {
        const depTagWeights: Record<string, number> = {}
        for (const pair of form.tagWeightsText.split(',')) {
          const [k, v] = pair.split('=').map((s) => s.trim())
          const num = Number(v)
          if (k && Number.isFinite(num) && num > 0) {
            depTagWeights[k] = num
          }
        }
        computedRule = {
          source: {
            kind: form.sourceKind,
            key:
              form.sourceKind === 'node_tag' ||
              form.sourceKind === 'custom_field' ||
              form.sourceKind === 'scheduled_tag'
                ? form.sourceKey.trim() || null
                : null,
            equals:
              form.sourceKind === 'custom_field'
                ? form.sourceEquals.trim() || null
                : null,
            ...(form.sourceKind === 'scheduled_tag'
              ? {
                  leadTimeMinutes: Math.max(
                    0,
                    Math.round(form.leadTimeMinutes),
                  ),
                }
              : {}),
          },
          direction: form.direction,
          allowedDepTagSlugs: form.allowedDepTags
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          ...(form.allowedImpacts.length > 0
            ? { allowedImpacts: [...form.allowedImpacts] }
            : {}),
          depTagWeights,
          minDistance: form.minDistance,
          maxDistance: Math.max(form.minDistance, form.maxDistance),
          flagAsAlert: form.scope === 'node' ? form.flagAsAlert : false,
        }
      }

      const stylePayload = {
        name: form.name,
        description: form.description,
        color: form.useColor ? form.color : null,
        lineWidth: form.useLineWidth ? form.lineWidth : null,
        lineStyle: form.useLineStyle ? form.lineStyle : null,
        animationType:
          form.scope === 'dependency' && form.useAnimation
            ? form.animationType
            : null,
        computedRule,
        alertLevel: form.scope === 'node' ? form.alertLevel : null,
      }

      if (form.id) {
        await updateTagFn({
          data: { id: form.id, ...stylePayload },
        })
      } else {
        const slug =
          form.slug.trim() ||
          form.name
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9.]+/g, '-')
            .replace(/\.{2,}/g, '.')
            .replace(/(^[.-]+|[.-]+$)/g, '')
        await createTagFn({
          data: {
            scope: form.scope,
            slug,
            ...stylePayload,
          },
        })
      }
      setDialogOpen(false)
      await router.invalidate()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save tag.')
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete(tag: TagItem) {
    setBusy(true)
    setError(null)
    try {
      await deleteTagFn({ data: { id: tag.id } })
      await router.invalidate()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete tag.')
    } finally {
      setBusy(false)
    }
  }

  const segItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  function renderTagList(title: string, scope: TagScope, items: ReadonlyArray<TagItem>) {
    return (
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {scope === 'node'
                ? 'Applied to system components. Styles mix on node borders.'
                : 'Applied to dependencies. Multiple tags mix color, weight, line style, and animation.'}
            </p>
          </div>
          {editable && (
            <Button
              size="sm"
              className="h-8 shrink-0 gap-1"
              onClick={() => openCreate(scope)}
            >
              <Plus className="h-3.5 w-3.5" />
              New tag
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-2.5">
          {items.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              No {scope} tags defined yet.
            </p>
          ) : (
            items.map((tag) => (
              <div
                key={tag.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/60 p-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-semibold"
                      style={{
                        color: tag.color ?? 'var(--foreground)',
                        borderColor: tag.color ?? 'var(--border)',
                        backgroundColor: tag.color
                          ? `color-mix(in oklch, ${tag.color} 12%, transparent)`
                          : 'var(--muted)',
                      }}
                    >
                      {tag.color && (
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                      )}
                      {tag.name}
                    </span>

                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant="outline" className="font-mono text-[10px] text-muted-foreground">
                        {tag.slug}
                      </Badge>
                      {tag.color && (
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {tag.color}
                        </Badge>
                      )}
                      {tag.lineWidth !== null && (
                        <Badge variant="outline" className="text-[10px]">
                          {tag.lineWidth}px
                        </Badge>
                      )}
                      {tag.lineStyle !== null && (
                        <Badge variant="outline" className="text-[10px]">
                          {TAG_LINE_STYLE_META[tag.lineStyle].label}
                        </Badge>
                      )}
                      {tag.animationType !== null && (
                        <Badge variant="secondary" className="text-[10px]">
                          {TAG_ANIMATION_META[tag.animationType].label}
                        </Badge>
                      )}
                      {tag.alertLevel !== null && (
                        <Badge variant="secondary" className="gap-1 text-[10px]">
                          <Bell className="h-2.5 w-2.5" />
                          {SEVERITY_LABELS[tag.alertLevel]}
                        </Badge>
                      )}
                      {tag.computedRule && (
                        <Badge className="gap-1 text-[10px]">
                          <Sparkles className="h-2.5 w-2.5" />
                          Computed ({tag.computedRule.minDistance}..
                          {tag.computedRule.maxDistance})
                        </Badge>
                      )}
                    </div>
                  </div>
                  {tag.computedRule && (
                    <p className="text-[11px] text-muted-foreground">
                      Auto-applied from {tag.computedRule.source.kind}
                      {tag.computedRule.source.key
                        ? ` (${tag.computedRule.source.key})`
                        : ''}
                      {tag.computedRule.source.kind === 'scheduled_tag' &&
                      tag.computedRule.source.leadTimeMinutes
                        ? ` · ${formatMinutesCompact(tag.computedRule.source.leadTimeMinutes)} before`
                        : ''}{' '}
                      · {tag.computedRule.direction} · dist{' '}
                      {tag.computedRule.minDistance}..
                      {tag.computedRule.maxDistance}
                      {tag.computedRule.allowedImpacts &&
                      tag.computedRule.allowedImpacts.length > 0
                        ? ` · impact: ${tag.computedRule.allowedImpacts.map((i) => DEPENDENCY_IMPACT_META[i].label).join(', ')}`
                        : ''}
                    </p>
                  )}
                  {tag.description && (
                    <p className="text-xs text-muted-foreground">
                      {tag.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <TagStylePreview tag={tag} />
                  {editable && (
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`Edit ${tag.name}`}
                        onClick={() => openEdit(tag)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${tag.name}`}
                        disabled={busy}
                        onClick={() => handleDelete(tag)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Tag Styles &amp; Visual Rules
          </h1>
          <p className="text-sm text-muted-foreground">
            Define separate tags for nodes and dependencies. Each tag can set one
            or several style properties — multiple tags on the same node or link
            mix together on the graph.
          </p>
        </div>
        <GraphJsonDialog
          snapshot={snapshot}
          user={session.user}
          triggerLabel="Export / Import JSON"
          onImported={async () => {
            await router.invalidate()
          }}
        />
      </div>

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {renderTagList('Dependency Tags', 'dependency', depTags)}
        {renderTagList('Node Tags', 'node', nodeTags)}
      </div>

      <section id="history" className="scroll-mt-20 space-y-3 pt-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">History</h2>
          <p className="text-sm text-muted-foreground">
            Every check is kept at first. Later, measurements are averaged in steps and only the
            changes of a status stay.
          </p>
        </div>
        <RetentionCard editable={session.user?.role === 'admin'} />
      </section>

      {/* Custom Fields Catalog */}
      <div className="space-y-3 pt-2">
        <div>
          <h2 className="text-lg font-semibold tracking-tight">
            Custom Fields
          </h2>
          <p className="text-sm text-muted-foreground">
            Define custom metadata schemas separately for nodes and
            dependencies. Use dot-separated prefixes (e.g.{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
              probe.http.url
            </code>
            ,{' '}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
              probe.icmp.host
            </code>
            ) to group related fields automatically.
          </p>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          {(
            [
              ['Dependency Custom Fields', 'dependency', depFields],
              ['Node Custom Fields', 'node', nodeFields],
            ] as const
          ).map(([title, scope, fields]) => (
            <Card key={scope}>
              <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
                <CardTitle className="text-base">{title}</CardTitle>
                {editable && (
                  <Button
                    size="sm"
                    className="h-8 shrink-0 gap-1"
                    onClick={() => openCreateField(scope)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    New field
                  </Button>
                )}
              </CardHeader>
              <CardContent className="space-y-3">
                {fields.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    No {scope} custom fields defined yet.
                  </p>
                ) : (
                  groupFieldsByPrefix(fields).map((grp) => (
                    <div key={grp.title} className="space-y-1.5">
                      <div className="flex items-center gap-1.5 px-0.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        <span>{grp.title}</span>
                        <span className="text-[10px] font-normal">
                          ({grp.items.length})
                        </span>
                      </div>
                      <div className="space-y-2">
                        {grp.items.map((field) => (
                          <div
                            key={field.id}
                            className="flex items-center justify-between gap-3 rounded-lg border bg-background/60 p-3"
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-medium">
                                  {field.label}
                                </span>
                                <Badge
                                  variant="outline"
                                  className="font-mono text-[10px]"
                                >
                                  {field.key}
                                </Badge>
                                <Badge
                                  variant="secondary"
                                  className="text-[10px]"
                                >
                                  {field.fieldType}
                                </Badge>
                                {field.computedRule && (
                                  <Badge className="gap-1 text-[10px]">
                                    <Sparkles className="h-2.5 w-2.5" />
                                    Computed
                                  </Badge>
                                )}
                                  {field.showOnGraph && (
                                    <Badge
                                      variant="outline"
                                      className="text-[10px]"
                                    >
                                      {scope === 'node'
                                        ? 'On node'
                                        : 'On edge'}
                                    </Badge>
                                  )}
                              </div>
                              {field.computedRule && (
                                <p className="text-xs text-muted-foreground">
                                  From {field.computedRule.source.kind}
                                  {field.computedRule.source.key
                                    ? ` (${field.computedRule.source.key})`
                                    : ''}
                                  {field.computedRule.source.kind ===
                                    'scheduled_tag' &&
                                  field.computedRule.source.leadTimeMinutes
                                    ? ` · ${formatMinutesCompact(field.computedRule.source.leadTimeMinutes)} before`
                                    : ''}{' '}
                                  · {field.computedRule.direction} · max dist{' '}
                                  {field.computedRule.maxDistance}
                                  {field.computedRule.outputMode === 'bands'
                                    ? ` · ${field.computedRule.bands.length} bands`
                                    : ' · numeric distance'}
                                  {field.computedRule.allowedImpacts &&
                                  field.computedRule.allowedImpacts.length > 0
                                    ? ` · impact: ${field.computedRule.allowedImpacts.map((i) => DEPENDENCY_IMPACT_META[i].label).join(', ')}`
                                    : ''}
                                </p>
                              )}
                              {field.fieldType === 'select' &&
                                field.options.length > 0 && (
                                  <p className="text-xs text-muted-foreground">
                                    Options: {field.options.join(', ')}
                                  </p>
                                )}
                            </div>
                            {editable && (
                              <div className="flex shrink-0 items-center gap-2">
                                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                                  <span className="hidden sm:inline">
                                    {scope === 'node'
                                      ? 'On node'
                                      : 'On edge'}
                                  </span>
                                  <Switch
                                    checked={field.showOnGraph}
                                    disabled={busy}
                                    onCheckedChange={(checked) =>
                                      handleToggleFieldOnGraph(field, checked)
                                    }
                                    aria-label={`Show ${field.label} on ${scope === 'node' ? 'node' : 'edge'}`}
                                  />
                                </label>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                                  aria-label={`Delete ${field.label}`}
                                  disabled={busy}
                                  onClick={() => handleDeleteField(field)}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      </div>

      <Dialog open={cfDialogOpen} onOpenChange={setCfDialogOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              New {cfScope === 'node' ? 'Node' : 'Dependency'} Custom Field
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateField} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="cf-label">Label</Label>
                <Input
                  id="cf-label"
                  required
                  placeholder="e.g. Dependent Outage Risk"
                  value={cfLabel}
                  onChange={(e) => setCfLabel(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="cf-key">Key (optional, dots group)</Label>
                <Input
                  id="cf-key"
                  placeholder="probe.http.url"
                  value={cfKey}
                  onChange={(e) => setCfKey(e.target.value)}
                />
              </div>
            </div>

            {cfScope === 'node' && (
              <div className="flex items-center justify-between rounded-lg border p-3">
                <div>
                  <Label htmlFor="cf-computed" className="text-sm font-medium">
                    Compute from graph distance
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Derive value automatically from distance to matching nodes
                    (e.g. dependent outage detection).
                  </p>
                </div>
                <Switch
                  id="cf-computed"
                  checked={cfIsComputed}
                  onCheckedChange={setCfIsComputed}
                />
              </div>
            )}

            {cfScope === 'node' && cfIsComputed ? (
              <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
                <div className="space-y-1.5">
                  <Label>Source nodes</Label>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={cfSourceKind}
                    onValueChange={(v) => {
                      if (v) setCfSourceKind(v as ComputedRuleSourceKind)
                    }}
                    className="flex-wrap justify-start"
                  >
                    <ToggleGroupItem
                      value="active_outage"
                      className={segItemClass}
                    >
                      Active Outage
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="planned_downtime"
                      className={segItemClass}
                    >
                      Planned
                    </ToggleGroupItem>
                    <ToggleGroupItem value="node_tag" className={segItemClass}>
                      Node Tag
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="custom_field"
                      className={segItemClass}
                    >
                      Custom Field
                    </ToggleGroupItem>
                    <ToggleGroupItem
                      value="scheduled_tag"
                      className={segItemClass}
                    >
                      Scheduled Tag
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                {(cfSourceKind === 'node_tag' ||
                  cfSourceKind === 'custom_field' ||
                  cfSourceKind === 'scheduled_tag') && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs">
                        {cfSourceKind === 'node_tag'
                          ? 'Node tag slug'
                          : cfSourceKind === 'scheduled_tag'
                            ? 'Scheduled tag slug (empty = any)'
                            : 'Field key'}
                      </Label>
                      <Input
                        required={cfSourceKind !== 'scheduled_tag'}
                        className="h-8 text-xs"
                        placeholder={
                          cfSourceKind === 'node_tag'
                            ? 'pci-dss'
                            : cfSourceKind === 'scheduled_tag'
                              ? 'maintenance (or empty)'
                              : 'sla_tier'
                        }
                        value={cfSourceKey}
                        onChange={(e) => setCfSourceKey(e.target.value)}
                      />
                    </div>
                    {cfSourceKind === 'custom_field' && (
                      <div className="space-y-1">
                        <Label className="text-xs">Equals value</Label>
                        <Input
                          className="h-8 text-xs"
                          placeholder="99.99%"
                          value={cfSourceEquals}
                          onChange={(e) => setCfSourceEquals(e.target.value)}
                        />
                      </div>
                    )}
                    {cfSourceKind === 'scheduled_tag' && (
                      <div className="space-y-1">
                        <Label className="text-xs">
                          Lead time before start (min, 0 = active)
                        </Label>
                        <Input
                          type="number"
                          min={0}
                          max={43200}
                          className="h-8 text-xs"
                          value={cfLeadTimeMinutes}
                          onChange={(e) =>
                            setCfLeadTimeMinutes(Number(e.target.value))
                          }
                        />
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {[0, 15, 60, 360, 1440].map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setCfLeadTimeMinutes(m)}
                              className="rounded border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                            >
                              {m === 0 ? 'Active' : formatMinutesCompact(m)}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">Traversal direction</Label>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      value={cfDirection}
                      onValueChange={(v) => {
                        if (v === 'downstream' || v === 'upstream')
                          setCfDirection(v)
                      }}
                      className="justify-start"
                    >
                      <ToggleGroupItem
                        value="downstream"
                        className={segItemClass}
                      >
                        Downstream →
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="upstream"
                        className={segItemClass}
                      >
                        ← Upstream
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="cf-max-dist" className="text-xs">
                      Max distance
                    </Label>
                    <Input
                      id="cf-max-dist"
                      type="number"
                      min={0}
                      max={20}
                      className="h-8 text-xs"
                      value={cfMaxDistance}
                      onChange={(e) => setCfMaxDistance(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Allowed dep tag slugs (optional)
                    </Label>
                    <Input
                      className="h-8 text-xs"
                      placeholder="technical, business"
                      value={cfAllowedDepTags}
                      onChange={(e) => setCfAllowedDepTags(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Dep tag weights (slug=cost)
                    </Label>
                    <Input
                      className="h-8 text-xs"
                      placeholder="async-queue=2"
                      value={cfTagWeightsText}
                      onChange={(e) => setCfTagWeightsText(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs">
                    Follow dependency impact (empty = all)
                  </Label>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    value={cfAllowedImpacts}
                    onValueChange={(v) =>
                      setCfAllowedImpacts(v as Array<DependencyImpact>)
                    }
                    className="flex-wrap justify-start"
                    aria-label="Follow dependency impact"
                  >
                    {DEPENDENCY_IMPACTS.map((impact) => (
                      <ToggleGroupItem
                        key={impact}
                        value={impact}
                        className={segItemClass}
                      >
                        {DEPENDENCY_IMPACT_META[impact].label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Output mode</Label>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={cfOutputMode}
                    onValueChange={(v) => {
                      if (v === 'distance' || v === 'bands') setCfOutputMode(v)
                    }}
                    className="justify-start"
                  >
                    <ToggleGroupItem value="bands" className={segItemClass}>
                      Distance bands
                    </ToggleGroupItem>
                    <ToggleGroupItem value="distance" className={segItemClass}>
                      Numeric distance
                    </ToggleGroupItem>
                  </ToggleGroup>
                </div>

                {cfOutputMode === 'bands' && (
                  <div className="space-y-1">
                    <Label className="text-xs">
                      Bands (maxDist=Label, comma-separated)
                    </Label>
                    <Input
                      required
                      className="h-8 text-xs"
                      value={cfBandsText}
                      onChange={(e) => setCfBandsText(e.target.value)}
                    />
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <Label htmlFor="cf-alert" className="text-xs font-medium">
                    Flag matching nodes as dependent outage alert
                  </Label>
                  <Switch
                    id="cf-alert"
                    checked={cfFlagAsAlert}
                    onCheckedChange={setCfFlagAsAlert}
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label>Field type</Label>
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={cfType}
                    onValueChange={(v) => {
                      if (v) setCfType(v as CustomFieldType)
                    }}
                    className="flex-wrap justify-start"
                  >
                    {(
                      ['text', 'number', 'url', 'boolean', 'select'] as const
                    ).map((t) => (
                      <ToggleGroupItem
                        key={t}
                        value={t}
                        className={segItemClass}
                      >
                        {t}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>

                {cfType === 'select' && (
                  <div className="space-y-1.5">
                    <Label htmlFor="cf-options">
                      Options (comma-separated)
                    </Label>
                    <Input
                      id="cf-options"
                      required
                      placeholder="REST, gRPC, Kafka, ISO 20022"
                      value={cfOptions}
                      onChange={(e) => setCfOptions(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}

            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <Label htmlFor="cf-show-graph" className="text-sm font-medium">
                  {cfScope === 'node'
                    ? 'Show on node card'
                    : 'Show on edge hover box'}
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  {cfScope === 'node'
                    ? 'Pin this property on graph nodes; uncheck to show only inside node detail tabs.'
                    : 'Include this property in the edge hover preview box.'}
                </p>
              </div>
              <Switch
                id="cf-show-graph"
                checked={cfShowOnGraph}
                onCheckedChange={setCfShowOnGraph}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setCfDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                Create Field
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {form.id ? 'Edit' : 'New'}{' '}
              {form.scope === 'node' ? 'Node Tag' : 'Dependency Tag'}
            </DialogTitle>
            <DialogDescription>
              Enable only the style properties this tag should contribute.
              Unset properties inherit or mix from other tags.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2.5">
              <span className="text-xs font-medium text-muted-foreground">
                Live preview
              </span>
              <TagStylePreview
                tag={{
                  scope: form.scope,
                  color: form.useColor ? form.color : null,
                  lineWidth: form.useLineWidth ? form.lineWidth : null,
                  lineStyle: form.useLineStyle ? form.lineStyle : null,
                  animationType:
                    form.scope === 'dependency' && form.useAnimation
                      ? form.animationType
                      : null,
                }}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="tag-name">Name</Label>
                <Input
                  id="tag-name"
                  required
                  placeholder="e.g. Regulatory"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                />
              </div>
              {!form.id && (
                <div className="space-y-1.5">
                  <Label htmlFor="tag-slug">Slug (optional)</Label>
                  <Input
                    id="tag-slug"
                    placeholder="e.g. probe.status.up"
                    value={form.slug}
                    onChange={(e) => setForm({ ...form, slug: e.target.value })}
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Use dots to group tags on one timeline bar (e.g.{' '}
                    <span className="font-mono">probe.status.up</span>,{' '}
                    <span className="font-mono">probe.status.down</span>).
                  </p>
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="tag-desc">Description</Label>
              <Input
                id="tag-desc"
                placeholder="When should teams apply this tag?"
                value={form.description}
                onChange={(e) =>
                  setForm({ ...form, description: e.target.value })
                }
              />
            </div>

            {form.scope === 'node' && (
              <div className="space-y-2 rounded-lg border p-3">
                <Label id="tag-alert" className="text-sm font-medium">
                  Alert
                </Label>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  aria-labelledby="tag-alert"
                  value={form.alertLevel ?? 'off'}
                  onValueChange={(v) => {
                    if (v) setForm({ ...form, alertLevel: parseSeverity(v) })
                  }}
                  className="justify-start"
                >
                  <ToggleGroupItem value="off" className={segItemClass}>
                    Off
                  </ToggleGroupItem>
                  {[...ALERT_SEVERITIES].reverse().map((level) => (
                    <ToggleGroupItem key={level} value={level} className={segItemClass}>
                      {SEVERITY_LABELS[level]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <p className="text-xs text-muted-foreground">
                  {form.alertLevel === null
                    ? 'Components with this tag do not alert because of it.'
                    : 'Every component that has this tag for 3 minutes sends an alert, and another message when the tag is gone.'}
                </p>
              </div>
            )}

            {/* Color property (optional) */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-color" className="text-sm font-medium">
                  Color
                </Label>
                <Switch
                  id="toggle-color"
                  checked={form.useColor}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, useColor: checked })
                  }
                />
              </div>
              {form.useColor && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {COLOR_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      onClick={() => setForm({ ...form, color: swatch })}
                      className="h-7 w-7 rounded-full border-2 transition-transform hover:scale-105"
                      style={{
                        backgroundColor: swatch,
                        borderColor:
                          form.color.toLowerCase() === swatch
                            ? 'var(--foreground)'
                            : 'transparent',
                      }}
                      aria-label={`Pick color ${swatch}`}
                    />
                  ))}
                  <input
                    type="color"
                    value={form.color}
                    onChange={(e) =>
                      setForm({ ...form, color: e.target.value })
                    }
                    className="h-7 w-9 cursor-pointer rounded border bg-transparent p-0.5"
                    aria-label="Custom color picker"
                  />
                  <Input
                    value={form.color}
                    onChange={(e) =>
                      setForm({ ...form, color: e.target.value })
                    }
                    className="h-8 w-24 font-mono text-xs"
                    aria-label="Hex color value"
                  />
                </div>
              )}
            </div>

            {/* Line/border thickness (optional) */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-width" className="text-sm font-medium">
                  {form.scope === 'node' ? 'Border thickness' : 'Line thickness'}
                </Label>
                <Switch
                  id="toggle-width"
                  checked={form.useLineWidth}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, useLineWidth: checked })
                  }
                />
              </div>
              {form.useLineWidth && (
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={String(form.lineWidth)}
                  onValueChange={(v) => {
                    if (v) setForm({ ...form, lineWidth: Number(v) })
                  }}
                  className="justify-start pt-1"
                >
                  {[1, 2, 3, 4, 5].map((w) => (
                    <ToggleGroupItem
                      key={w}
                      value={String(w)}
                      className={segItemClass}
                    >
                      {w}px
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
            </div>

            {/* Line/border style (optional) */}
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="toggle-style" className="text-sm font-medium">
                  {form.scope === 'node' ? 'Border style' : 'Line style'}
                </Label>
                <Switch
                  id="toggle-style"
                  checked={form.useLineStyle}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, useLineStyle: checked })
                  }
                />
              </div>
              {form.useLineStyle && (
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={form.lineStyle}
                  onValueChange={(v) => {
                    if (v) setForm({ ...form, lineStyle: v as TagLineStyle })
                  }}
                  className="justify-start pt-1"
                >
                  {(
                    Object.entries(TAG_LINE_STYLE_META) as Array<
                      [TagLineStyle, { label: string }]
                    >
                  ).map(([key, meta]) => (
                    <ToggleGroupItem
                      key={key}
                      value={key}
                      className={segItemClass}
                    >
                      {meta.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
            </div>

            {/* Line animation type (optional, dependency tags) */}
            {form.scope === 'dependency' && (
              <div className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <Label htmlFor="toggle-anim" className="text-sm font-medium">
                    Line animation
                  </Label>
                  <Switch
                    id="toggle-anim"
                    checked={form.useAnimation}
                    onCheckedChange={(checked) =>
                      setForm({ ...form, useAnimation: checked })
                    }
                  />
                </div>
                {form.useAnimation && (
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={form.animationType}
                    onValueChange={(v) => {
                      if (v)
                        setForm({
                          ...form,
                          animationType: v as TagAnimationType,
                        })
                    }}
                    className="flex-wrap justify-start pt-1"
                  >
                    {(
                      Object.entries(TAG_ANIMATION_META) as Array<
                        [TagAnimationType, { label: string }]
                      >
                    ).map(([key, meta]) => (
                      <ToggleGroupItem
                        key={key}
                        value={key}
                        className={segItemClass}
                      >
                        {meta.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                )}
              </div>
            )}

            {/* Auto-compute tag from graph distance */}
            <div className="space-y-3 rounded-lg border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <Label
                    htmlFor="toggle-tag-computed"
                    className="text-sm font-medium"
                  >
                    Auto-apply from graph distance
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    Automatically attach this tag (and mix its style) based on
                    distance to matching nodes.
                  </p>
                </div>
                <Switch
                  id="toggle-tag-computed"
                  checked={form.isComputed}
                  onCheckedChange={(checked) =>
                    setForm({ ...form, isComputed: checked })
                  }
                />
              </div>

              {form.isComputed && (
                <div className="space-y-3 border-t pt-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">Source nodes</Label>
                    <ToggleGroup
                      type="single"
                      variant="outline"
                      value={form.sourceKind}
                      onValueChange={(v) => {
                        if (v)
                          setForm({
                            ...form,
                            sourceKind: v as ComputedRuleSourceKind,
                          })
                      }}
                      className="flex-wrap justify-start"
                    >
                      <ToggleGroupItem
                        value="active_outage"
                        className={segItemClass}
                      >
                        Active Outage
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="planned_downtime"
                        className={segItemClass}
                      >
                        Planned
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="node_tag"
                        className={segItemClass}
                      >
                        Node Tag
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="custom_field"
                        className={segItemClass}
                      >
                        Custom Field
                      </ToggleGroupItem>
                      <ToggleGroupItem
                        value="scheduled_tag"
                        className={segItemClass}
                      >
                        Scheduled Tag
                      </ToggleGroupItem>
                    </ToggleGroup>
                  </div>

                  {(form.sourceKind === 'node_tag' ||
                    form.sourceKind === 'custom_field' ||
                    form.sourceKind === 'scheduled_tag') && (
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label className="text-xs">
                          {form.sourceKind === 'node_tag'
                            ? 'Node tag slug'
                            : form.sourceKind === 'scheduled_tag'
                              ? 'Scheduled tag slug (empty = any)'
                              : 'Field key'}
                        </Label>
                        <Input
                          required={form.sourceKind !== 'scheduled_tag'}
                          className="h-8 text-xs"
                          placeholder={
                            form.sourceKind === 'node_tag'
                              ? 'pci-dss'
                              : form.sourceKind === 'scheduled_tag'
                                ? 'maintenance (or empty)'
                                : 'sla_tier'
                          }
                          value={form.sourceKey}
                          onChange={(e) =>
                            setForm({ ...form, sourceKey: e.target.value })
                          }
                        />
                      </div>
                      {form.sourceKind === 'custom_field' && (
                        <div className="space-y-1">
                          <Label className="text-xs">Equals value</Label>
                          <Input
                            className="h-8 text-xs"
                            placeholder="99.99%"
                            value={form.sourceEquals}
                            onChange={(e) =>
                              setForm({ ...form, sourceEquals: e.target.value })
                            }
                          />
                        </div>
                      )}
                      {form.sourceKind === 'scheduled_tag' && (
                        <div className="space-y-1">
                          <Label className="text-xs">
                            Lead time before start (min, 0 = active)
                          </Label>
                          <Input
                            type="number"
                            min={0}
                            max={43200}
                            className="h-8 text-xs"
                            value={form.leadTimeMinutes}
                            onChange={(e) =>
                              setForm({
                                ...form,
                                leadTimeMinutes: Number(e.target.value),
                              })
                            }
                          />
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {[0, 15, 60, 360, 1440].map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() =>
                                  setForm({ ...form, leadTimeMinutes: m })
                                }
                                className="rounded border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                              >
                                {m === 0 ? 'Active' : formatMinutesCompact(m)}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label className="text-xs">Direction</Label>
                      <ToggleGroup
                        type="single"
                        variant="outline"
                        value={form.direction}
                        onValueChange={(v) => {
                          if (v === 'downstream' || v === 'upstream')
                            setForm({ ...form, direction: v })
                        }}
                        className="justify-start"
                      >
                        <ToggleGroupItem
                          value="downstream"
                          className={segItemClass}
                        >
                          Down →
                        </ToggleGroupItem>
                        <ToggleGroupItem
                          value="upstream"
                          className={segItemClass}
                        >
                          ← Up
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Min dist</Label>
                      <Input
                        type="number"
                        min={0}
                        max={20}
                        className="h-8 text-xs"
                        value={form.minDistance}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            minDistance: Number(e.target.value),
                          })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Max dist</Label>
                      <Input
                        type="number"
                        min={0}
                        max={20}
                        className="h-8 text-xs"
                        value={form.maxDistance}
                        onChange={(e) =>
                          setForm({
                            ...form,
                            maxDistance: Number(e.target.value),
                          })
                        }
                      />
                    </div>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label className="text-xs">
                        Allowed dep tags (optional)
                      </Label>
                      <Input
                        className="h-8 text-xs"
                        placeholder="technical, business"
                        value={form.allowedDepTags}
                        onChange={(e) =>
                          setForm({ ...form, allowedDepTags: e.target.value })
                        }
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">
                        Dep tag weights (slug=cost)
                      </Label>
                      <Input
                        className="h-8 text-xs"
                        placeholder="async-queue=2"
                        value={form.tagWeightsText}
                        onChange={(e) =>
                          setForm({ ...form, tagWeightsText: e.target.value })
                        }
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">
                      Follow dependency impact (empty = all)
                    </Label>
                    <ToggleGroup
                      type="multiple"
                      variant="outline"
                      value={[...form.allowedImpacts]}
                      onValueChange={(v) =>
                        setForm({
                          ...form,
                          allowedImpacts: v as Array<DependencyImpact>,
                        })
                      }
                      className="flex-wrap justify-start"
                      aria-label="Follow dependency impact"
                    >
                      {DEPENDENCY_IMPACTS.map((impact) => (
                        <ToggleGroupItem
                          key={impact}
                          value={impact}
                          className={segItemClass}
                        >
                          {DEPENDENCY_IMPACT_META[impact].label}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </div>

                  {form.scope === 'node' && (
                    <div className="flex items-center justify-between pt-1">
                      <Label
                        htmlFor="toggle-tag-alert"
                        className="text-xs font-medium"
                      >
                        Flag matched nodes as alert on graph
                      </Label>
                      <Switch
                        id="toggle-tag-alert"
                        checked={form.flagAsAlert}
                        onCheckedChange={(checked) =>
                          setForm({ ...form, flagAsAlert: checked })
                        }
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {form.id ? 'Save Changes' : 'Create Tag'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <AppVersion className="inline-block" />
    </div>
  )
}
