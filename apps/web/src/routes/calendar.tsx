import { useMemo, useState } from 'react'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useRouter,
} from '@tanstack/react-router'
import {
  AlertTriangle,
  CalendarClock,
  Pencil,
  Plus,
  Rocket,
  Star,
  Tag,
  Trash2,
  XCircle,
} from 'lucide-react'
import { TagScheduleDialog } from '@/components/TagScheduleDialog'
import { EVENT_KIND_LABELS, SEVERITY_STYLES } from '@/components/mesh/status-styles'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  CALENDAR_SEARCH_DEFAULTS,
  calendarSearchValidator,
  type CalendarKindFilter,
  type CalendarSearch,
  type ComponentItem,
  type DowntimeEventItem,
  type ImpactSeverity,
  type TagItem,
  type TagScheduleItem,
} from '@/domain/schema'
import {
  formatMinutesCompact,
  type EvaluatedTagSchedule,
} from '@/domain/tag-schedules'
import {
  deleteTagScheduleFn,
  getMeshSnapshotFn,
  getSessionInfoFn,
  updateTagScheduleFn,
} from '@/server/functions'

export const Route = createFileRoute('/calendar')({
  validateSearch: calendarSearchValidator,
  search: {
    middlewares: [stripSearchParams(CALENDAR_SEARCH_DEFAULTS)],
  },
  loaderDeps: ({ search }) => ({ graph: search.graph }),
  loader: async ({ deps }) => {
    const [snapshot, session] = await Promise.all([
      getMeshSnapshotFn({ data: { graph: deps.graph } }),
      getSessionInfoFn(),
    ])
    return { snapshot, session }
  },
  pendingComponent: CalendarPending,
  component: CalendarPage,
})

function CalendarPending() {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-3 p-4 md:p-6">
      <Skeleton className="h-9 w-72" />
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="h-28 w-full rounded-xl" />
    </div>
  )
}

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))
}

type UnifiedCalendarItem =
  | {
      readonly entryType: 'schedule'
      readonly sortTime: number
      readonly evaluated: EvaluatedTagSchedule
      readonly source: ComponentItem | undefined
      readonly tag: TagItem | undefined
      readonly affectedMonitored: ReadonlyArray<ComponentItem>
    }
  | {
      readonly entryType: 'event'
      readonly sortTime: number
      readonly event: DowntimeEventItem
      readonly source: ComponentItem | undefined
      readonly affectedMonitored: ReadonlyArray<{
        readonly component: ComponentItem
        readonly severity: ImpactSeverity
      }>
    }

function CalendarPage() {
  const { snapshot, session } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()

  const [showPast, setShowPast] = useState(false)
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false)
  const [editingSchedule, setEditingSchedule] =
    useState<TagScheduleItem | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const canSchedule =
    session.user?.role === 'admin' || session.user?.role === 'component_owner'

  function updateSearch(patch: Partial<CalendarSearch>) {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
    })
  }

  const componentById = useMemo(
    () => new Map(snapshot.mesh.components.map((c) => [c.id, c])),
    [snapshot.mesh.components],
  )
  const tagById = useMemo(
    () => new Map(snapshot.tags.map((t) => [t.id, t])),
    [snapshot.tags],
  )
  const monitoredSet = useMemo(
    () => new Set(snapshot.subscriptions.map((s) => s.componentId)),
    [snapshot.subscriptions],
  )

  // Build downstream reachability map so scheduled tags show which watched nodes depend on them
  const downstreamByComp = useMemo(() => {
    const adj = new Map<string, Array<string>>()
    for (const dep of snapshot.mesh.dependencies) {
      const list = adj.get(dep.sourceId) ?? []
      list.push(dep.targetId)
      adj.set(dep.sourceId, list)
    }
    return adj
  }, [snapshot.mesh.dependencies])

  const unifiedEntries = useMemo(() => {
    const entries: Array<UnifiedCalendarItem> = []

    if (search.kind === 'all' || search.kind === 'scheduled_tag') {
      const here = new Set(snapshot.tagSchedules.map((s) => s.id))
      for (const evaluated of snapshot.tagScheduleEval.items) {
        if (!here.has(evaluated.schedule.id)) continue
        if (
          !showPast &&
          (evaluated.phase === 'completed' || evaluated.phase === 'cancelled')
        ) {
          continue
        }
        const sourceId = evaluated.schedule.componentId
        // BFS downstream to find watched dependents
        const visited = new Set<string>([sourceId])
        const queue = [sourceId]
        while (queue.length > 0) {
          const curr = queue.shift()!
          for (const next of downstreamByComp.get(curr) ?? []) {
            if (!visited.has(next)) {
              visited.add(next)
              queue.push(next)
            }
          }
        }
        const affectedMonitored = snapshot.components.filter(
          (c) => monitoredSet.has(c.id) && visited.has(c.id),
        )
        if (search.monitoredOnly && affectedMonitored.length === 0) continue

        entries.push({
          entryType: 'schedule',
          sortTime: Date.parse(evaluated.schedule.startsAt),
          evaluated,
          source: componentById.get(sourceId),
          tag: tagById.get(evaluated.schedule.tagId),
          affectedMonitored,
        })
      }
    }

    if (search.kind !== 'scheduled_tag') {
      for (const event of snapshot.events) {
        if (event.status === 'resolved') continue
        if (search.kind !== 'all' && event.kind !== search.kind) continue
        const affectedMonitored = snapshot.components
          .filter((comp) => {
            if (!monitoredSet.has(comp.id)) return false
            if (comp.id === event.componentId) return true
            const state = snapshot.propagation.components[comp.id]
            return Boolean(
              state?.propagatedImpacts.some(
                (imp) => imp.source.kind === 'event' && imp.source.event.id === event.id,
              ),
            )
          })
          .map((comp) => {
            const state = snapshot.propagation.components[comp.id]
            const via = state?.propagatedImpacts.find(
              (imp) => imp.source.kind === 'event' && imp.source.event.id === event.id,
            )
            return {
              component: comp,
              severity:
                via?.severity ?? state?.effectiveSeverity ?? 'operational',
            }
          })
        if (search.monitoredOnly && affectedMonitored.length === 0) continue

        entries.push({
          entryType: 'event',
          sortTime: Date.parse(event.startsAt),
          event,
          source: componentById.get(event.componentId),
          affectedMonitored,
        })
      }
    }

    entries.sort((a, b) => a.sortTime - b.sortTime)
    return entries
  }, [
    snapshot,
    search.kind,
    search.monitoredOnly,
    showPast,
    componentById,
    tagById,
    monitoredSet,
    downstreamByComp,
  ])

  async function handleCancelSchedule(schedule: TagScheduleItem) {
    setBusyId(schedule.id)
    setActionError(null)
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
      await router.invalidate()
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to update schedule.',
      )
    } finally {
      setBusyId(null)
    }
  }

  async function handleDeleteSchedule(id: string) {
    setBusyId(id)
    setActionError(null)
    try {
      await deleteTagScheduleFn({ data: { id } })
      await router.invalidate()
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Failed to delete schedule.',
      )
    } finally {
      setBusyId(null)
    }
  }

  const segmentedItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            Schedule &amp; Events
          </h1>
          <p className="text-xs text-muted-foreground">
            Time-bounded node tags (downtimes, maintenance, freezes, releases)
            and active incidents.
          </p>
        </div>

        {canSchedule && (
          <Button
            size="sm"
            className="gap-1.5"
            onClick={() => {
              setEditingSchedule(null)
              setScheduleDialogOpen(true)
            }}
          >
            <Plus className="h-4 w-4" />
            Schedule Tag
          </Button>
        )}
      </div>

      {actionError && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {actionError}
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <ToggleGroup
          type="single"
          variant="outline"
          value={search.kind}
          onValueChange={(v) => {
            if (v) updateSearch({ kind: v as CalendarKindFilter })
          }}
          aria-label="Calendar kind filter"
        >
          <ToggleGroupItem value="all" className={segmentedItemClass}>
            All
          </ToggleGroupItem>
          <ToggleGroupItem value="scheduled_tag" className={segmentedItemClass}>
            Scheduled Tags
          </ToggleGroupItem>
          <ToggleGroupItem value="outage" className={segmentedItemClass}>
            Outages
          </ToggleGroupItem>
          <ToggleGroupItem
            value="planned_downtime"
            className={segmentedItemClass}
          >
            Planned
          </ToggleGroupItem>
          <ToggleGroupItem value="release" className={segmentedItemClass}>
            Releases
          </ToggleGroupItem>
        </ToggleGroup>

        <div className="flex flex-wrap items-center gap-4">
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-xs">
            <Switch
              checked={showPast}
              onCheckedChange={setShowPast}
              aria-label="Show completed and cancelled schedules"
            />
            <span>Show past / cancelled</span>
          </label>

          <label className="inline-flex min-h-9 cursor-pointer items-center gap-2 text-xs">
            <Switch
              checked={search.monitoredOnly}
              onCheckedChange={(checked) =>
                updateSearch({ monitoredOnly: checked })
              }
              aria-label="Affecting my monitored components only"
            />
            <span>Watched only</span>
          </label>
        </div>
      </div>

      {unifiedEntries.length === 0 ? (
        <Card>
          <CardContent className="space-y-2 py-10 text-center text-sm text-muted-foreground">
            <p>No active or upcoming scheduled tags or events match this filter.</p>
            {canSchedule && (
              <Button
                size="sm"
                variant="outline"
                className="mt-2 gap-1.5"
                onClick={() => {
                  setEditingSchedule(null)
                  setScheduleDialogOpen(true)
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Schedule your first tag window
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {unifiedEntries.map((entry) => {
            if (entry.entryType === 'schedule') {
              const { evaluated, source, tag, affectedMonitored } = entry
              const { schedule, phase, minutesUntilStart, minutesUntilEnd } =
                evaluated
              const accentColor = tag?.color ?? 'var(--status-planned)'
              const phaseBadge =
                phase === 'active'
                  ? {
                      label:
                        minutesUntilEnd !== null
                          ? `Active · ends in ${formatMinutesCompact(minutesUntilEnd)}`
                          : 'Active now',
                      cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
                    }
                  : phase === 'upcoming'
                    ? {
                        label:
                          minutesUntilStart !== null
                            ? `Starts in ${formatMinutesCompact(minutesUntilStart)}`
                            : 'Upcoming',
                        cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
                      }
                    : phase === 'cancelled'
                      ? {
                          label: 'Cancelled',
                          cls: 'bg-muted text-muted-foreground border-border',
                        }
                      : {
                          label: 'Completed',
                          cls: 'bg-muted text-muted-foreground border-border',
                        }

              return (
                <Card
                  key={schedule.id}
                  className={
                    phase === 'cancelled' || phase === 'completed'
                      ? 'opacity-65'
                      : undefined
                  }
                  style={{
                    borderLeftWidth: '4px',
                    borderLeftColor: accentColor,
                  }}
                >
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium"
                          style={{
                            color: tag?.color ?? 'var(--foreground)',
                            borderColor: tag?.color ?? 'var(--border)',
                            backgroundColor: tag?.color
                              ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                              : 'var(--muted)',
                          }}
                        >
                          <Tag className="h-3 w-3" />
                          {tag?.name ?? 'Unknown tag'}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${phaseBadge.cls}`}
                        >
                          {phaseBadge.label}
                        </span>
                        {schedule.externalRef && (
                          <Badge variant="secondary">
                            {schedule.externalRef}
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">
                          {formatDateTime(schedule.startsAt)} →{' '}
                          {formatDateTime(schedule.endsAt)}
                        </span>
                        {canSchedule && (
                          <div className="ml-1 flex items-center gap-0.5">
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7"
                              disabled={busyId === schedule.id}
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
                              disabled={busyId === schedule.id}
                              onClick={() => handleCancelSchedule(schedule)}
                              aria-label={
                                schedule.cancelledAt
                                  ? 'Restore schedule'
                                  : 'Cancel schedule'
                              }
                            >
                              <XCircle className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="h-7 w-7 text-destructive hover:text-destructive"
                              disabled={busyId === schedule.id}
                              onClick={() => handleDeleteSchedule(schedule.id)}
                              aria-label="Delete schedule"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </div>
                    <CardTitle className="mt-1 text-base">
                      {schedule.title}
                    </CardTitle>
                  </CardHeader>

                  <CardContent className="space-y-2.5 text-sm">
                    {schedule.description && (
                      <p className="text-muted-foreground">
                        {schedule.description}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      {source && (
                        <Link
                          to="/"
                          search={{ selected: source.slug }}
                          className="font-medium underline-offset-2 hover:underline"
                        >
                          Node: {source.name} ({source.team})
                        </Link>
                      )}

                      {affectedMonitored.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-muted-foreground">
                            <Star
                              className="h-3.5 w-3.5 fill-current"
                              style={{ color: 'var(--status-monitored)' }}
                            />
                            Affects watched:
                          </span>
                          {affectedMonitored.map((comp) => (
                            <Link
                              key={comp.id}
                              to="/"
                              search={{ selected: comp.slug }}
                              className="rounded-md bg-muted px-2 py-0.5 font-medium hover:underline"
                            >
                              {comp.name}
                            </Link>
                          ))}
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )
            }

            // Legacy downtime/release event card
            const { event, source, affectedMonitored } = entry
            const sevStyle =
              event.kind === 'outage'
                ? SEVERITY_STYLES.outage
                : event.kind === 'planned_downtime'
                  ? SEVERITY_STYLES.planned
                  : SEVERITY_STYLES.release

            return (
              <Card
                key={event.id}
                style={{
                  borderLeftWidth: '4px',
                  borderLeftColor: sevStyle.colorVar,
                }}
              >
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium"
                        style={{
                          color: sevStyle.colorVar,
                          backgroundColor: sevStyle.bgVar,
                        }}
                      >
                        {event.kind === 'outage' ? (
                          <AlertTriangle className="h-3.5 w-3.5" />
                        ) : event.kind === 'planned_downtime' ? (
                          <CalendarClock className="h-3.5 w-3.5" />
                        ) : (
                          <Rocket className="h-3.5 w-3.5" />
                        )}
                        {EVENT_KIND_LABELS[event.kind]}
                      </span>
                      {event.externalRef && (
                        <Badge variant="secondary">{event.externalRef}</Badge>
                      )}
                      {event.externalSource && (
                        <Badge variant="outline" className="text-[11px]">
                          {event.externalSource}
                        </Badge>
                      )}
                    </div>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(event.startsAt)}
                      {event.endsAt
                        ? ` → ${formatDateTime(event.endsAt)}`
                        : ' (ongoing)'}
                    </span>
                  </div>
                  <CardTitle className="mt-1 text-base">{event.title}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {event.description && (
                    <p className="text-muted-foreground">{event.description}</p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      {source && (
                        <Link
                          to="/"
                          search={{ selected: source.slug }}
                          className="font-medium underline-offset-2 hover:underline"
                        >
                          Source: {source.name} ({source.team})
                        </Link>
                      )}
                    </div>

                    {affectedMonitored.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <Star
                            className="h-3.5 w-3.5 fill-current"
                            style={{ color: 'var(--status-monitored)' }}
                          />
                          Impacts watched:
                        </span>
                        {affectedMonitored.map(({ component, severity }) => (
                          <Link
                            key={component.id}
                            to="/"
                            search={{ selected: component.slug }}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium"
                            style={{
                              color: SEVERITY_STYLES[severity].colorVar,
                              backgroundColor: SEVERITY_STYLES[severity].bgVar,
                            }}
                          >
                            {component.name} ({SEVERITY_STYLES[severity].label})
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <TagScheduleDialog
        open={scheduleDialogOpen}
        onOpenChange={setScheduleDialogOpen}
        components={snapshot.components}
        tags={snapshot.tags}
        customFields={snapshot.customFields}
        editingSchedule={editingSchedule}
        onSaved={async () => {
          await router.invalidate()
        }}
      />
    </div>
  )
}
