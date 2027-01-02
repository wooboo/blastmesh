import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  History,
  ListChecks,
  Pencil,
  Plus,
  Sparkles,
  Star,
  Tag,
  Trash2,
  XCircle,
} from 'lucide-react'
import { ALERTS_MUTED_TAG, STATUS_TAG_DOWN } from '@/domain/alert-tags'
import { describeReason } from '@/domain/alerts'
import { CRITICAL_TAG, SEVERITY_LABELS } from '@/domain/severity'
import { TagScheduleDialog } from '@/components/TagScheduleDialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type {
  ComponentItem,
  DependencyItem,
  EventKind,
  SessionUser,
  TagItem,
  TagScheduleItem,
} from '@/domain/schema'
import { parseFieldKey } from '@/domain/field-groups'
import { DEPENDENCY_IMPACT_META } from '@/domain/impact'
import { isJobField, listJobs } from '@/domain/jobs'
import { isOnGraph } from '@/domain/schema'
import { formatMinutesCompact } from '@/domain/tag-schedules'
import { useRealtime } from '@/lib/realtime'
import { cn } from '@/lib/utils'
import {
  canCreateComponent,
  canManageComponent,
  canManageDependencies,
  canManageTags,
} from '@/server/rbac'
import type { MeshSnapshot } from '@/server/service'
import {
  createEventFn,
  deleteTagScheduleFn,
  setComponentCustomFieldsFn,
  setComponentTagsFn,
  setDependencyCustomFieldsFn,
  setDependencyTagsFn,
  setAlertsMutedFn,
  toggleSubscriptionFn,
  updateCustomFieldFn,
  updateEventStatusFn,
  updateTagScheduleFn,
} from '@/server/functions'
import { EVENT_KIND_LABELS, SEVERITY_STYLES } from './status-styles'
import { ComponentGraphs } from './ComponentGraphs'
import { ComponentJobs } from './ComponentJobs'
import { NodeHistoryPanel } from './NodeHistoryPanel'
import { PropertyEditor } from './PropertyEditor'

interface ComponentDetailSheetProps {
  readonly component: ComponentItem | null
  readonly snapshot: MeshSnapshot
  readonly user: SessionUser | null
  readonly onClose: () => void
  readonly onSelectComponent: (slug: string) => void
  readonly onMutated: () => Promise<void>
}

export function ComponentDetailSheet({
  component,
  snapshot,
  user,
  onClose,
  onSelectComponent,
  onMutated,
}: ComponentDetailSheetProps) {
  const realtime = useRealtime()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<
    'overview' | 'properties' | 'schedule' | 'history'
  >('overview')
  const [activePropTab, setActivePropTab] = useState<string>('tags')
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0)
  const [eventDialogOpen, setEventDialogOpen] = useState(false)
  const [eventKind, setEventKind] = useState<EventKind>('outage')
  const [eventTitle, setEventTitle] = useState('')
  const [eventDescription, setEventDescription] = useState('')
  const [eventExternalRef, setEventExternalRef] = useState('')
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)
  const [editingSchedule, setEditingSchedule] =
    useState<TagScheduleItem | null>(null)
  const [showPastSchedules, setShowPastSchedules] = useState(false)
  const [editingDepId, setEditingDepId] = useState<string | null>(null)
  const [openDepPropsId, setOpenDepPropsId] = useState<string | null>(null)

  // Auto-refresh open NodeHistoryPanel when SSE reports changes for this component
  useEffect(() => {
    if (!component || realtime.revision === 0) return
    if (
      realtime.lastComponentSlugs.length === 0 ||
      realtime.lastComponentSlugs.includes(component.slug)
    ) {
      setHistoryRefreshToken((n) => n + 1)
    }
  }, [component, realtime.revision, realtime.lastComponentSlugs])

  const nodeFieldDefs = useMemo(
    () =>
      snapshot.customFields.filter(
        (f) => f.scope === 'node' && f.computedRule === null,
      ),
    [snapshot.customFields],
  )

  const nodeDefKeys = useMemo(
    () => new Set(nodeFieldDefs.map((f) => f.key)),
    [nodeFieldDefs],
  )

  const visiblePropertyCount = useMemo(() => {
    if (!component) return 0
    return Object.keys(component.customFields).filter(
      (k) => nodeDefKeys.has(k) || !isJobField(k),
    ).length
  }, [component, nodeDefKeys])

  if (!component) {
    return <Sheet open={false} onOpenChange={() => {}} />
  }

  const impact = snapshot.propagation.components[component.id]
  const subscription = snapshot.subscriptions.find(
    (s) => s.componentId === component.id,
  )
  const isMonitored = Boolean(subscription)
  const canEdit = canManageComponent(user, component)
  const canToggleFieldVisibility = canManageTags(user)

  async function handleToggleFieldOnGraph(
    fieldId: string,
    nextShow: boolean,
  ) {
    setBusy(true)
    setError(null)
    try {
      await updateCustomFieldFn({
        data: { id: fieldId, showOnGraph: nextShow },
      })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to update field visibility.',
      )
    } finally {
      setBusy(false)
    }
  }

  const componentById = new Map(snapshot.mesh.components.map((c) => [c.id, c]))
  const tagById = new Map(snapshot.tags.map((t) => [t.id, t]))
  const allNodeTags = snapshot.tags.filter(
    (t) => t.scope === 'node' && t.computedRule === null,
  )
  const activeScheduledTagIds =
    snapshot.tagScheduleEval.activeTagIdsByComponent[component.id] ?? []
  const componentSchedules = snapshot.tagScheduleEval.items.filter(
    (item) => item.schedule.componentId === component.id,
  )
  const activeAndUpcomingSchedules = componentSchedules.filter(
    (item) => item.phase === 'active' || item.phase === 'upcoming',
  )
  const visibleSchedules = showPastSchedules
    ? componentSchedules
    : activeAndUpcomingSchedules
  const computedNodeTraces =
    snapshot.computedTags.nodeTracesByComponent[component.id] ?? []
  const allDepTags = snapshot.tags.filter(
    (t) => t.scope === 'dependency' && t.computedRule === null,
  )
  const computedFieldDefs = snapshot.customFields.filter(
    (f) => f.scope === 'node' && f.computedRule !== null,
  )
  const computedForComp = snapshot.computedFields[component.id] ?? {}
  const depFieldDefs = snapshot.customFields.filter(
    (f) => f.scope === 'dependency' && f.computedRule === null,
  )

  const validPropTabKeys = [
    'tags',
    'properties',
    ...(computedFieldDefs.length > 0 ? ['computed'] : []),
  ]
  const effectivePropTab = validPropTabKeys.includes(activePropTab)
    ? activePropTab
    : 'tags'

  const activeTagsCount = new Set([
    ...component.tagIds,
    ...activeScheduledTagIds,
    ...computedNodeTraces.map((t) => t.tagId),
  ]).size

  async function handleToggleCancelSchedule(schedule: TagScheduleItem) {
    setBusy(true)
    setError(null)
    try {
      await updateTagScheduleFn({
        data: {
          id: schedule.id,
          tagId: schedule.tagId,
          title: schedule.title,
          description: schedule.description,
          startsAt: schedule.startsAt,
          endsAt: schedule.endsAt,
          externalRef: schedule.externalRef,
          cancelledAt: schedule.cancelledAt ? null : new Date().toISOString(),
        },
      })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update tag schedule.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteSchedule(id: string) {
    setBusy(true)
    setError(null)
    try {
      await deleteTagScheduleFn({ data: { id } })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete tag schedule.',
      )
    } finally {
      setBusy(false)
    }
  }

  const upstreamDeps = snapshot.mesh.dependencies.filter(
    (d) => d.targetId === component.id,
  )
  const downstreamDeps = snapshot.mesh.dependencies.filter(
    (d) => d.sourceId === component.id,
  )

  const severityStyle = SEVERITY_STYLES[impact?.effectiveSeverity ?? 'operational']

  const mutedTag = snapshot.tags.find(
    (t) => t.scope === 'node' && t.slug === ALERTS_MUTED_TAG,
  )
  const alertsMuted = Boolean(mutedTag && component.tagIds.includes(mutedTag.id))

  const outageLevel =
    snapshot.tags.find((t) => t.scope === 'node' && t.slug === STATUS_TAG_DOWN)?.alertLevel ??
    'warning'
  const isCritical = snapshot.tags.some(
    (t) =>
      t.scope === 'node' &&
      t.slug === CRITICAL_TAG &&
      component.tagIds.includes(t.id),
  )

  async function handleToggleAlertsMuted(muted: boolean) {
    if (!component || !canEdit) return
    setBusy(true)
    setError(null)
    try {
      await setAlertsMutedFn({ data: { componentId: component.id, muted } })
      await onMutated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change alerts.')
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleMonitor(monitored: boolean) {
    if (!component) return
    setBusy(true)
    setError(null)
    try {
      await toggleSubscriptionFn({
        data: {
          componentId: component.id,
          monitored,
          notifyPlanned: true,
          notifyUnplanned: true,
        },
      })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update subscription.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleNodeTag(tagId: string) {
    if (!component || !canEdit) return
    const next = component.tagIds.includes(tagId)
      ? component.tagIds.filter((id) => id !== tagId)
      : [...component.tagIds, tagId]
    setBusy(true)
    setError(null)
    try {
      await setComponentTagsFn({
        data: { componentId: component.id, tagIds: next },
      })
      setHistoryRefreshToken((n) => n + 1)
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update node tags.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleToggleDepTag(dep: DependencyItem, tagId: string) {
    const next = dep.tagIds.includes(tagId)
      ? dep.tagIds.filter((id) => id !== tagId)
      : [...dep.tagIds, tagId]
    setBusy(true)
    setError(null)
    try {
      await setDependencyTagsFn({
        data: { dependencyId: dep.id, tagIds: next },
      })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update dependency tags.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateEvent(e: React.FormEvent) {
    e.preventDefault()
    if (!component) return
    setBusy(true)
    setError(null)
    try {
      const now = new Date()
      const startsAt =
        eventKind === 'outage'
          ? now.toISOString()
          : new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString()
      const endsAt =
        eventKind === 'outage'
          ? null
          : new Date(now.getTime() + 6 * 60 * 60 * 1000).toISOString()
      await createEventFn({
        data: {
          componentId: component.id,
          kind: eventKind,
          status: eventKind === 'outage' ? 'active' : 'scheduled',
          title: eventTitle,
          description: eventDescription,
          startsAt,
          endsAt,
          externalSource: eventExternalRef.trim() ? 'manual' : null,
          externalRef: eventExternalRef.trim() || null,
        },
      })
      setEventTitle('')
      setEventDescription('')
      setEventExternalRef('')
      setEventDialogOpen(false)
      await onMutated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create event.')
    } finally {
      setBusy(false)
    }
  }

  async function handleResolveEvent(eventId: string) {
    setBusy(true)
    setError(null)
    try {
      await updateEventStatusFn({
        data: { eventId, status: 'resolved' },
      })
      await onMutated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve event.')
    } finally {
      setBusy(false)
    }
  }

  function renderDependencyRow(
    dep: DependencyItem,
    directionLabel: string,
    peer: ComponentItem,
  ) {
    const src = componentById.get(dep.sourceId)
    const dst = componentById.get(dep.targetId)
    const canEditDep =
      src && dst ? canManageDependencies(user, src, dst) : false
    const appliedTags = dep.tagIds
      .map((id) => tagById.get(id))
      .filter((t): t is TagItem => Boolean(t))
    const isEditingTags = editingDepId === dep.id
    const isPropsOpen = openDepPropsId === dep.id
    const depDefByKey = new Map(depFieldDefs.map((f) => [f.key, f]))
    const populatedDepEntries = Object.entries(dep.customFields).map(
      ([k, v]) => {
        const def = depDefByKey.get(k)
        const isUrl =
          typeof v === 'string' &&
          /^https?:\/\//i.test(v) &&
          (def === undefined || def.fieldType === 'url')
        return {
          key: k,
          label: def ? def.label : parseFieldKey(k).leaf,
          isUrl,
          value: v,
        }
      },
    )

    return (
      <div key={dep.id} className="rounded-lg border bg-card p-2.5 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelectComponent(peer.slug)}
            className="text-left text-sm font-medium underline-offset-2 hover:underline"
          >
            {directionLabel}
            {!isOnGraph(peer, snapshot.graph.id) && (
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                not on this graph
              </span>
            )}
          </button>
          <div className="flex items-center gap-1">
            <Badge variant="outline" className="text-[11px]">
              {DEPENDENCY_IMPACT_META[dep.impact].label}
            </Badge>
            {canEditDep && (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-[11px]"
                  onClick={() =>
                    setEditingDepId(isEditingTags ? null : dep.id)
                  }
                >
                  <Tag className="mr-1 h-3 w-3" />
                  Tags
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-1.5 text-[11px]"
                  onClick={() =>
                    setOpenDepPropsId(isPropsOpen ? null : dep.id)
                  }
                >
                  <ListChecks className="mr-1 h-3 w-3" />
                  Properties
                </Button>
              </>
            )}
          </div>
        </div>

        {appliedTags.length > 0 && !isEditingTags && (
          <div className="flex flex-wrap items-center gap-1">
            {appliedTags.map((tag) => (
              <span
                key={tag.id}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                style={{
                  color: tag.color ?? 'var(--foreground)',
                  backgroundColor: tag.color
                    ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                    : 'var(--muted)',
                }}
              >
                {tag.color && (
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ backgroundColor: tag.color }}
                  />
                )}
                {tag.name}
              </span>
            ))}
          </div>
        )}

        {isEditingTags && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/50 p-2">
            {allDepTags.map((tag) => {
              const active = dep.tagIds.includes(tag.id)
              return (
                <button
                  key={tag.id}
                  type="button"
                  disabled={busy}
                  onClick={() => handleToggleDepTag(dep, tag.id)}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  {tag.color && (
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: tag.color }}
                    />
                  )}
                  {tag.name}
                </button>
              )
            })}
          </div>
        )}

        {!isPropsOpen && populatedDepEntries.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {populatedDepEntries.map((entry) => {
              const display =
                typeof entry.value === 'boolean'
                  ? entry.value
                    ? 'Yes'
                    : 'No'
                  : String(entry.value)
              return (
                <span
                  key={entry.key}
                  className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                >
                  <span className="font-medium text-foreground">
                    {entry.label}:
                  </span>
                  {entry.isUrl && typeof entry.value === 'string' ? (
                    <a
                      href={entry.value}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 underline"
                    >
                      link
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  ) : (
                    <span>{display}</span>
                  )}
                </span>
              )
            })}
          </div>
        )}

        {isPropsOpen && (
          <div className="rounded-md bg-muted/40 p-2.5">
            <PropertyEditor
              key={dep.id}
              scope="dependency"
              values={dep.customFields}
              fieldDefs={snapshot.customFields}
              canEdit={canEditDep}
              canManageDefs={canToggleFieldVisibility}
              onSavePatch={async (patch) => {
                await setDependencyCustomFieldsFn({
                  data: { dependencyId: dep.id, customFields: patch },
                })
                await onMutated()
              }}
              onDefsChanged={onMutated}
            />
          </div>
        )}

        <p className="text-xs text-muted-foreground">
          {dep.impactDescription}
        </p>
      </div>
    )
  }

  return (
    <Sheet open={Boolean(component)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader className="pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium"
              style={{
                color: severityStyle.colorVar,
                backgroundColor: severityStyle.bgVar,
              }}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: severityStyle.colorVar }}
              />
              {severityStyle.label}
            </span>
            <Badge variant="outline">{component.team}</Badge>
          </div>
          <SheetTitle className="mt-1 text-xl">{component.name}</SheetTitle>
          <SheetDescription>{component.description}</SheetDescription>
          <div className="pt-2">
            <ToggleGroup
              type="single"
              variant="outline"
              value={activeTab}
              onValueChange={(v) => {
                if (
                  v === 'overview' ||
                  v === 'properties' ||
                  v === 'schedule' ||
                  v === 'history'
                ) {
                  setActiveTab(v)
                }
              }}
              className="grid w-full grid-cols-4"
              aria-label="Node detail view"
            >
              <ToggleGroupItem
                value="overview"
                className="px-1.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                Overview
              </ToggleGroupItem>
              <ToggleGroupItem
                value="properties"
                className="gap-1 px-1.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                <ListChecks className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Fields</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="schedule"
                className="gap-1 px-1.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                <CalendarClock className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">
                  Schedule
                  {activeAndUpcomingSchedules.length > 0
                    ? ` (${activeAndUpcomingSchedules.length})`
                    : ''}
                </span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="history"
                className="gap-1 px-1.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                <History className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">History</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </SheetHeader>

        <div className="mt-4 space-y-5 px-4 pb-6">
          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}

          {activeTab === 'history' && (
            <NodeHistoryPanel
              component={component}
              tags={snapshot.tags}
              fieldDefs={nodeFieldDefs}
              refreshToken={historyRefreshToken}
            />
          )}

          {activeTab === 'properties' && (
            <div className="space-y-4">
              {/* Sub-tabs for Tags, Properties, and Computed */}
              <div className="flex flex-wrap items-center gap-1.5 border-b pb-2.5">
                <button
                  type="button"
                  onClick={() => setActivePropTab('tags')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    effectivePropTab === 'tags'
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <Tag className="h-3 w-3" />
                  <span>Tags</span>
                  <span className="text-[10px] opacity-80">
                    ({activeTagsCount})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePropTab('properties')}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                    effectivePropTab === 'properties'
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
                  )}
                >
                  <ListChecks className="h-3 w-3" />
                  <span>Properties</span>
                  <span className="text-[10px] opacity-80">
                    ({visiblePropertyCount})
                  </span>
                </button>

                {computedFieldDefs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActivePropTab('computed')}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                      effectivePropTab === 'computed'
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-muted/40 text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Computed</span>
                    <span className="text-[10px] opacity-80">
                      ({computedFieldDefs.length})
                    </span>
                  </button>
                )}
              </div>

              {/* Sub-tab: Tags */}
              {effectivePropTab === 'tags' && (
                <div className="space-y-3 rounded-lg border bg-card p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <Tag className="h-3.5 w-3.5" />
                      Manual Node Tags
                    </span>
                    <Link
                      to="/settings"
                      className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      Manage styles
                    </Link>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {allNodeTags.map((tag) => {
                      const active = component.tagIds.includes(tag.id)
                      const isScheduledNow = activeScheduledTagIds.includes(
                        tag.id,
                      )
                      if (!active && !isScheduledNow && !canEdit) return null
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          disabled={busy || !canEdit}
                          onClick={() => handleToggleNodeTag(tag.id)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-all',
                            active || isScheduledNow
                              ? 'opacity-100'
                              : 'border-dashed border-border bg-transparent text-muted-foreground opacity-60 hover:opacity-100',
                          )}
                          style={
                            active || isScheduledNow
                              ? {
                                  color: tag.color ?? 'var(--foreground)',
                                  borderColor: tag.color ?? 'var(--primary)',
                                  backgroundColor: tag.color
                                    ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                                    : 'var(--muted)',
                                }
                              : undefined
                          }
                        >
                          {isScheduledNow && !active ? (
                            <CalendarClock className="h-3 w-3 shrink-0" />
                          ) : tag.color ? (
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                          ) : null}
                          {tag.name}
                          {isScheduledNow && !active && (
                            <span className="text-[10px] opacity-75">
                              (scheduled)
                            </span>
                          )}
                        </button>
                      )
                    })}
                    {!canEdit &&
                      component.tagIds.length === 0 &&
                      activeScheduledTagIds.length === 0 &&
                      computedNodeTraces.length === 0 && (
                        <span className="text-xs text-muted-foreground">
                          No node tags assigned.
                        </span>
                      )}
                  </div>

                  {computedNodeTraces.length > 0 && (
                    <div className="space-y-1.5 border-t pt-2.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Computed &amp; Reminder Tags
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {computedNodeTraces.map((trace) => {
                          const tag = tagById.get(trace.tagId)
                          if (!tag) return null
                          return (
                            <span
                              key={trace.tagId}
                              className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                              style={{
                                color: tag.color ?? 'var(--foreground)',
                                borderColor: tag.color ?? 'var(--border)',
                                backgroundColor: tag.color
                                  ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                                  : 'var(--muted)',
                              }}
                            >
                              <Sparkles className="h-3 w-3 shrink-0" />
                              <span>{tag.name}</span>
                              <span className="text-[10px] opacity-75">
                                {trace.scheduleMinutesUntilStart !== undefined &&
                                trace.scheduleMinutesUntilStart !== null &&
                                trace.scheduleMinutesUntilStart > 0
                                  ? `(in ${formatMinutesCompact(trace.scheduleMinutesUntilStart)}${trace.distance > 0 ? ` · ← ${trace.sourceComponentName}` : ''})`
                                  : `(← ${trace.sourceComponentName}, d=${trace.distance})`}
                              </span>
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Sub-tab: Computed fields */}
              {effectivePropTab === 'computed' && computedFieldDefs.length > 0 && (
                <div className="space-y-2 rounded-lg border bg-card p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <Sparkles className="h-3.5 w-3.5" />
                      Computed from Graph
                    </span>
                    <Link
                      to="/settings"
                      className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      Edit rules
                    </Link>
                  </div>
                  <div className="space-y-1.5">
                    {computedFieldDefs.map((field) => {
                      const trace = computedForComp[field.key]
                      const srcComp = trace?.sourceComponentId
                        ? componentById.get(trace.sourceComponentId)
                        : null
                      return (
                        <div
                          key={field.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/45 px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-muted-foreground">
                              {field.label}
                            </span>
                            {canToggleFieldVisibility ? (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleToggleFieldOnGraph(
                                    field.id,
                                    !field.showOnGraph,
                                  )
                                }
                                title={
                                  field.showOnGraph
                                    ? 'Visible on graph node (click to hide)'
                                    : 'Hidden on graph node (click to show on node)'
                                }
                                className="inline-flex items-center text-muted-foreground/70 hover:text-foreground"
                              >
                                {field.showOnGraph ? (
                                  <Eye className="h-3 w-3 text-primary" />
                                ) : (
                                  <EyeOff className="h-3 w-3 opacity-50" />
                                )}
                              </button>
                            ) : (
                              field.showOnGraph && (
                                <Eye
                                  className="h-3 w-3 text-muted-foreground/70"
                                  aria-label="Visible on graph node"
                                />
                              )
                            )}
                          </div>
                          {trace ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className="rounded px-1.5 py-0.5 font-medium"
                                style={
                                  trace.isAlert
                                    ? {
                                        color: 'var(--status-outage)',
                                        backgroundColor:
                                          'var(--status-outage-bg)',
                                      }
                                    : {
                                        color: 'var(--foreground)',
                                        backgroundColor: 'var(--background)',
                                      }
                                }
                              >
                                {String(trace.value)}
                              </span>
                              {trace.distance !== null &&
                                trace.sourceComponentName && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      srcComp && onSelectComponent(srcComp.slug)
                                    }
                                    className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                                  >
                                    {trace.distance === 0
                                      ? 'self'
                                      : `← ${trace.sourceComponentName} (dist ${trace.distance})`}
                                  </button>
                                )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground/60">—</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Sub-tab: Properties */}
              {effectivePropTab === 'properties' && (
                <div className="rounded-lg border bg-card p-3">
                  <PropertyEditor
                    key={component.id}
                    scope="node"
                    values={component.customFields}
                    fieldDefs={snapshot.customFields}
                    excludeUndefinedKey={isJobField}
                    canEdit={canEdit}
                    canManageDefs={canToggleFieldVisibility}
                    onSavePatch={async (patch) => {
                      await setComponentCustomFieldsFn({
                        data: { componentId: component.id, customFields: patch },
                      })
                      setHistoryRefreshToken((n) => n + 1)
                      await onMutated()
                    }}
                    onDefsChanged={onMutated}
                  />
                </div>
              )}
            </div>
          )}

          {activeTab === 'schedule' && (
            <div className="space-y-5">
              {/* Scheduled Tags on this component */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Scheduled Tags</h3>
                  <div className="flex items-center gap-2">
                    {componentSchedules.length >
                      activeAndUpcomingSchedules.length && (
                      <button
                        type="button"
                        onClick={() => setShowPastSchedules((v) => !v)}
                        className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      >
                        {showPastSchedules ? 'Hide past' : 'Show past'}
                      </button>
                    )}
                    {canEdit && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5"
                        onClick={() => {
                          setEditingSchedule(null)
                          setScheduleDialogOpen(true)
                        }}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Schedule Tag
                      </Button>
                    )}
                  </div>
                </div>

                {visibleSchedules.length === 0 ? (
                  <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                    No active or upcoming scheduled tags for {component.name}.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {visibleSchedules.map((item) => {
                      const {
                        schedule,
                        phase,
                        minutesUntilStart,
                        minutesUntilEnd,
                      } = item
                      const tag = tagById.get(schedule.tagId)
                      return (
                        <div
                          key={schedule.id}
                          className={cn(
                            'rounded-lg border p-3',
                            (phase === 'completed' || phase === 'cancelled') &&
                              'opacity-65',
                          )}
                          style={{
                            borderLeftWidth: '3px',
                            borderLeftColor:
                              tag?.color ?? 'var(--status-planned)',
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                                  style={{
                                    color: tag?.color ?? 'var(--foreground)',
                                    backgroundColor: tag?.color
                                      ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                                      : 'var(--muted)',
                                  }}
                                >
                                  <Tag className="h-2.5 w-2.5" />
                                  {tag?.name ?? 'Tag'}
                                </span>
                                <Badge variant="outline" className="text-[10px]">
                                  {phase === 'active'
                                    ? minutesUntilEnd !== null
                                      ? `Active · ${formatMinutesCompact(minutesUntilEnd)} left`
                                      : 'Active'
                                    : phase === 'upcoming'
                                      ? minutesUntilStart !== null
                                        ? `Starts in ${formatMinutesCompact(minutesUntilStart)}`
                                        : 'Upcoming'
                                      : phase}
                                </Badge>
                                {schedule.externalRef && (
                                  <Badge
                                    variant="secondary"
                                    className="text-[10px]"
                                  >
                                    {schedule.externalRef}
                                  </Badge>
                                )}
                              </div>
                              <div className="text-sm font-medium">
                                {schedule.title}
                              </div>
                              {schedule.description && (
                                <p className="text-xs text-muted-foreground">
                                  {schedule.description}
                                </p>
                              )}
                              <div className="text-[11px] text-muted-foreground">
                                {new Date(schedule.startsAt).toLocaleString()} →{' '}
                                {new Date(schedule.endsAt).toLocaleString()}
                              </div>
                            </div>
                            {canEdit && (
                              <div className="flex shrink-0 items-center gap-0.5">
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7"
                                  disabled={busy}
                                  onClick={() => {
                                    setEditingSchedule(schedule)
                                    setScheduleDialogOpen(true)
                                  }}
                                  aria-label="Edit schedule"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7"
                                  disabled={busy}
                                  onClick={() =>
                                    handleToggleCancelSchedule(schedule)
                                  }
                                  aria-label="Cancel or restore schedule"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  className="h-7 w-7 text-destructive hover:text-destructive"
                                  disabled={busy}
                                  onClick={() =>
                                    handleDeleteSchedule(schedule.id)
                                  }
                                  aria-label="Delete schedule"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <Separator />

              {/* Legacy / Incident events */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold">
                    Active Incidents &amp; Releases
                  </h3>
                  {canEdit && (
                    <Dialog
                      open={eventDialogOpen}
                      onOpenChange={setEventDialogOpen}
                    >
                      <DialogTrigger asChild>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 gap-1.5"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Report Outage
                        </Button>
                      </DialogTrigger>
                      <DialogContent>
                        <DialogHeader>
                          <DialogTitle>
                            New Event on {component.name}
                          </DialogTitle>
                        </DialogHeader>
                        <form onSubmit={handleCreateEvent} className="space-y-4">
                          <div className="space-y-1.5">
                            <Label htmlFor="event-kind">Event Type</Label>
                            <Select
                              value={eventKind}
                              onValueChange={(v) =>
                                setEventKind(v as EventKind)
                              }
                            >
                              <SelectTrigger id="event-kind">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="outage">
                                  Unplanned Outage (active now)
                                </SelectItem>
                                <SelectItem value="planned_downtime">
                                  Planned Downtime (legacy event)
                                </SelectItem>
                                <SelectItem value="release">
                                  Release (no downtime)
                                </SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="event-title">Title</Label>
                            <Input
                              id="event-title"
                              required
                              placeholder="e.g. Database failover incident"
                              value={eventTitle}
                              onChange={(e) => setEventTitle(e.target.value)}
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="event-desc">
                              Impact description
                            </Label>
                            <Input
                              id="event-desc"
                              placeholder="What stops working or degrades?"
                              value={eventDescription}
                              onChange={(e) =>
                                setEventDescription(e.target.value)
                              }
                            />
                          </div>
                          <div className="space-y-1.5">
                            <Label htmlFor="event-ref">
                              External ticket / CR (optional)
                            </Label>
                            <Input
                              id="event-ref"
                              placeholder="e.g. CHG0042189 or INC-2026-0891"
                              value={eventExternalRef}
                              onChange={(e) =>
                                setEventExternalRef(e.target.value)
                              }
                            />
                          </div>
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() => setEventDialogOpen(false)}
                            >
                              Cancel
                            </Button>
                            <Button type="submit" disabled={busy}>
                              Save Event
                            </Button>
                          </div>
                        </form>
                      </DialogContent>
                    </Dialog>
                  )}
                </div>

                {impact &&
                (impact.isProbeDown || impact.directEvents.length > 0) ? (
                  <div className="space-y-2">
                    {impact.isProbeDown && (
                      <div
                        className="space-y-1 rounded-lg border p-3"
                        style={{ borderColor: SEVERITY_STYLES.outage.colorVar }}
                      >
                        <span
                          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                          style={{
                            color: SEVERITY_STYLES.outage.colorVar,
                            backgroundColor: SEVERITY_STYLES.outage.bgVar,
                          }}
                        >
                          <AlertTriangle className="h-3 w-3" />
                          Outage
                        </span>
                        <div className="text-sm font-medium">
                          {component.name} is down
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {describeReason(component)}
                        </p>
                      </div>
                    )}
                    {impact.directEvents.map((evt) => {
                      const evtSev =
                        evt.kind === 'outage'
                          ? SEVERITY_STYLES.outage
                          : evt.kind === 'planned_downtime'
                            ? SEVERITY_STYLES.planned
                            : SEVERITY_STYLES.release
                      return (
                        <div
                          key={evt.id}
                          className="rounded-lg border p-3"
                          style={{ borderColor: evtSev.colorVar }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium"
                                  style={{
                                    color: evtSev.colorVar,
                                    backgroundColor: evtSev.bgVar,
                                  }}
                                >
                                  {evt.kind === 'outage' ? (
                                    <AlertTriangle className="h-3 w-3" />
                                  ) : (
                                    <CalendarClock className="h-3 w-3" />
                                  )}
                                  {EVENT_KIND_LABELS[evt.kind]}
                                </span>
                                {evt.externalRef && (
                                  <Badge
                                    variant="secondary"
                                    className="text-[11px]"
                                  >
                                    {evt.externalRef}
                                  </Badge>
                                )}
                              </div>
                              <div className="text-sm font-medium">
                                {evt.title}
                              </div>
                              {evt.description && (
                                <p className="text-xs text-muted-foreground">
                                  {evt.description}
                                </p>
                              )}
                            </div>
                            {canEdit && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 shrink-0 gap-1 text-xs"
                                disabled={busy}
                                onClick={() => handleResolveEvent(evt.id)}
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Resolve
                              </Button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    No active incidents on this component.
                  </p>
                )}
              </div>
            </div>
          )}

          {activeTab === 'overview' && (
            <>
              <ComponentJobs jobs={listJobs(component)} />

              <ComponentGraphs
                key={component.id}
                component={component}
                graph={snapshot.graph}
                graphs={snapshot.graphs}
                canChange={canCreateComponent(user)}
                canDelete={user?.role === 'admin'}
                onChanged={onMutated}
                onDeleted={onClose}
              />

              {/* Quick tags & schedule summary strip */}
              {(activeTagsCount > 0 || activeAndUpcomingSchedules.length > 0) && (
                <div className="space-y-2 rounded-lg border bg-card p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Active Tags &amp; Windows
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveTab('properties')}
                      className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      All tags &amp; fields →
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {Array.from(
                      new Set([
                        ...component.tagIds,
                        ...activeScheduledTagIds,
                        ...computedNodeTraces.map((t) => t.tagId),
                      ]),
                    ).map((tid) => {
                      const tag = tagById.get(tid)
                      if (!tag) return null
                      const isScheduled = activeScheduledTagIds.includes(tid)
                      return (
                        <span
                          key={tid}
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                          style={{
                            color: tag.color ?? 'var(--foreground)',
                            borderColor: tag.color ?? 'var(--border)',
                            backgroundColor: tag.color
                              ? `color-mix(in oklch, ${tag.color} 12%, transparent)`
                              : 'var(--muted)',
                          }}
                        >
                          {isScheduled ? (
                            <CalendarClock className="h-3 w-3 shrink-0" />
                          ) : tag.computedRule ? (
                            <Sparkles className="h-3 w-3 shrink-0" />
                          ) : tag.color ? (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                          ) : null}
                          {tag.name}
                        </span>
                      )
                    })}
                  </div>
                  {activeAndUpcomingSchedules.length > 0 && (
                    <div className="flex items-center justify-between border-t pt-2 text-xs">
                      <span className="text-muted-foreground">
                        Next window:{' '}
                        <span className="font-medium text-foreground">
                          {activeAndUpcomingSchedules[0]!.schedule.title}
                        </span>{' '}
                        (
                        {activeAndUpcomingSchedules[0]!.phase === 'active'
                          ? 'active now'
                          : activeAndUpcomingSchedules[0]!.minutesUntilStart !==
                              null
                            ? `in ${formatMinutesCompact(activeAndUpcomingSchedules[0]!.minutesUntilStart!)}`
                            : 'upcoming'}
                        )
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab('schedule')}
                        className="shrink-0 font-medium underline-offset-2 hover:underline"
                      >
                        Schedule →
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Monitoring / subscription */}
          <div className="rounded-lg border bg-card p-3.5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Star
                  className="h-4 w-4"
                  style={{
                    color: isMonitored
                      ? 'var(--status-monitored)'
                      : 'var(--muted-foreground)',
                    fill: isMonitored ? 'var(--status-monitored)' : 'none',
                  }}
                />
                <span className="text-sm font-medium">
                  Monitor this component
                </span>
              </div>
              <Switch
                checked={isMonitored}
                disabled={busy || !user}
                onCheckedChange={(checked) => handleToggleMonitor(checked)}
                aria-label="Monitor this component"
              />
            </div>

            {!user && (
              <p className="mt-2 text-xs text-muted-foreground">
                Sign in to watch components and highlight upstream impact.
              </p>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              Highlights the component for you. It does not send notifications.
            </p>
            <div className="mt-3 flex items-center justify-between gap-3 border-t pt-3">
              <div>
                <div className="text-sm font-medium">
                  Alert when down:{' '}
                  {SEVERITY_LABELS[isCritical ? 'critical' : outageLevel].toLowerCase()}
                </div>
                <p className="text-xs text-muted-foreground">
                  {isCritical ? 'Remove' : 'Add'} the tag{' '}
                  <code>{CRITICAL_TAG}</code> to change the level. Other alerts come from
                  the tags of the component, whose levels are in{' '}
                  <Link to="/settings" className="underline underline-offset-2">
                    Settings
                  </Link>
                  .
                </p>
              </div>
              <Switch
                checked={!alertsMuted}
                disabled={busy || !canEdit}
                onCheckedChange={(checked) => handleToggleAlertsMuted(!checked)}
                aria-label="Alert when this component is down"
              />
            </div>
          </div>

          {/* Upstream propagated impacts (overview) */}
          {impact && impact.propagatedImpacts.length > 0 && (
            <div className="space-y-2 pt-1">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Upstream Impact Reaching This Component
              </h4>
              {impact.propagatedImpacts.map((imp) => {
                const impStyle = SEVERITY_STYLES[imp.severity]
                const srcComp = componentById.get(imp.sourceComponentId)
                const hidden = imp.pathIds.flatMap((id) => {
                  const c = componentById.get(id)
                  return c && !isOnGraph(c, snapshot.graph.id) && c !== component ? [c.name] : []
                })
                return (
                  <div
                    key={`${imp.source.kind === 'event' ? imp.source.event.id : `comp:${imp.sourceComponentId}`}-${imp.pathIds.join('>')}`}
                    className="rounded-lg border bg-muted/40 p-3 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        className="font-medium underline-offset-2 hover:underline"
                        onClick={() =>
                          srcComp && onSelectComponent(srcComp.slug)
                        }
                      >
                        From {imp.sourceComponentName}
                      </button>
                      <span
                        className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                        style={{
                          color: impStyle.colorVar,
                          backgroundColor: impStyle.bgVar,
                        }}
                      >
                        {impStyle.label}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {imp.source.kind === 'event'
                        ? `${imp.source.event.title} (via ${imp.viaImpacts.join(' → ')})`
                        : `${imp.sourceComponentName} is down (via ${imp.viaImpacts.join(' → ')})`}
                      {hidden.length > 0 && <div>Not on this graph: {hidden.join(', ')}</div>}
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <Separator />

          {/* Upstream dependencies */}
          <div className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
              Depends On ({upstreamDeps.length})
            </h3>
            {upstreamDeps.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No upstream dependencies registered.
              </p>
            ) : (
              <div className="space-y-2">
                {upstreamDeps.map((dep) => {
                  const src = componentById.get(dep.sourceId)
                  if (!src) return null
                  return renderDependencyRow(
                    dep,
                    `${src.name} → ${component.name}`,
                    src,
                  )
                })}
              </div>
            )}
          </div>

          {/* Downstream dependents */}
          <div className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold">
              <ArrowDownRight className="h-4 w-4 text-muted-foreground" />
              Used By ({downstreamDeps.length})
            </h3>
            {downstreamDeps.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No downstream dependents registered.
              </p>
            ) : (
              <div className="space-y-2">
                {downstreamDeps.map((dep) => {
                  const dst = componentById.get(dep.targetId)
                  if (!dst) return null
                  return renderDependencyRow(
                    dep,
                    `${component.name} → ${dst.name}`,
                    dst,
                  )
                })}
              </div>
            )}
          </div>
            </>
          )}
        </div>
      </SheetContent>
      <TagScheduleDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        components={snapshot.mesh.components}
        tags={snapshot.tags}
        customFields={snapshot.customFields}
        fixedComponentId={component.id}
        editingSchedule={editingSchedule}
        onSaved={onMutated}
      />
    </Sheet>
  )
}
