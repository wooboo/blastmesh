import { useMemo } from 'react'
import { Link, createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { AlertTriangle, CalendarClock, Rocket, Star } from 'lucide-react'
import { EVENT_KIND_LABELS, SEVERITY_STYLES } from '@/components/mesh/status-styles'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  CALENDAR_SEARCH_DEFAULTS,
  calendarSearchValidator,
  type CalendarKindFilter,
  type CalendarSearch,
} from '@/domain/schema'
import { getMeshSnapshotFn } from '@/server/functions'

export const Route = createFileRoute('/calendar')({
  validateSearch: calendarSearchValidator,
  search: {
    middlewares: [stripSearchParams(CALENDAR_SEARCH_DEFAULTS)],
  },
  loader: () => getMeshSnapshotFn(),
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

function CalendarPage() {
  const snapshot = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  function updateSearch(patch: Partial<CalendarSearch>) {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
    })
  }

  const componentById = useMemo(
    () => new Map(snapshot.components.map((c) => [c.id, c])),
    [snapshot.components],
  )
  const monitoredSet = useMemo(
    () => new Set(snapshot.subscriptions.map((s) => s.componentId)),
    [snapshot.subscriptions],
  )

  const eventsWithImpact = useMemo(() => {
    return snapshot.events
      .filter((e) => e.status !== 'resolved')
      .filter((e) => (search.kind === 'all' ? true : e.kind === search.kind))
      .map((event) => {
        const affectedMonitored = snapshot.components
          .filter((comp) => {
            if (!monitoredSet.has(comp.id)) return false
            if (comp.id === event.componentId) return true
            const state = snapshot.propagation.components[comp.id]
            return Boolean(
              state?.propagatedImpacts.some((imp) => imp.event.id === event.id),
            )
          })
          .map((comp) => {
            const state = snapshot.propagation.components[comp.id]
            const via = state?.propagatedImpacts.find(
              (imp) => imp.event.id === event.id,
            )
            return {
              component: comp,
              severity: via?.severity ?? state?.effectiveSeverity ?? 'operational',
            }
          })
        return { event, affectedMonitored }
      })
      .filter((entry) =>
        search.monitoredOnly ? entry.affectedMonitored.length > 0 : true,
      )
      .sort(
        (a, b) =>
          new Date(a.event.startsAt).getTime() -
          new Date(b.event.startsAt).getTime(),
      )
  }, [snapshot, search.kind, search.monitoredOnly, monitoredSet])

  const segmentedItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 p-4 md:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <ToggleGroup
          type="single"
          variant="outline"
          value={search.kind}
          onValueChange={(v) => {
            if (v) updateSearch({ kind: v as CalendarKindFilter })
          }}
          aria-label="Event kind filter"
        >
          <ToggleGroupItem value="all" className={segmentedItemClass}>
            All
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

        <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm">
          <Switch
            checked={search.monitoredOnly}
            onCheckedChange={(checked) =>
              updateSearch({ monitoredOnly: checked })
            }
            aria-label="Affecting my monitored components only"
          />
          <span>Affecting my watched components</span>
        </label>
      </div>

      {eventsWithImpact.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            No active or scheduled events match the current filter.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {eventsWithImpact.map(({ event, affectedMonitored }) => {
            const source = componentById.get(event.componentId)
            const sevStyle =
              event.kind === 'outage'
                ? SEVERITY_STYLES.outage
                : event.kind === 'planned_downtime'
                  ? SEVERITY_STYLES.planned
                  : SEVERITY_STYLES.release

            return (
              <Card
                key={event.id}
                style={{ borderLeftWidth: '4px', borderLeftColor: sevStyle.colorVar }}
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
                      {event.endsAt ? ` → ${formatDateTime(event.endsAt)}` : ' (ongoing)'}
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
    </div>
  )
}
