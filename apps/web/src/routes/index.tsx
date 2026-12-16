import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, stripSearchParams, useRouter } from '@tanstack/react-router'
import {
  AlertTriangle,
  CalendarClock,
  RotateCcw,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { GraphJsonDialog } from '@/components/GraphJsonDialog'
import { MultiSelectFilter } from '@/components/MultiSelectFilter'
import { ComponentDetailSheet } from '@/components/mesh/ComponentDetailSheet'
import { EdgeDetailSheet } from '@/components/mesh/EdgeDetailSheet'
import { MeshCanvas } from '@/components/mesh/MeshCanvas'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  MESH_SEARCH_DEFAULTS,
  meshSearchValidator,
  parseMultiFilter,
  type MeshDisplay,
  type MeshEventFilter,
  type MeshMode,
  type MeshSearch,
} from '@/domain/schema'
import { getMeshSnapshotFn, getSessionInfoFn } from '@/server/functions'
import { canManageTags } from '@/server/rbac'

export const Route = createFileRoute('/')({
  validateSearch: meshSearchValidator,
  search: {
    middlewares: [stripSearchParams(MESH_SEARCH_DEFAULTS)],
  },
  loaderDeps: ({ search }) => ({ graph: search.graph }),
  loader: async ({ deps }) => {
    const [snapshot, session] = await Promise.all([
      getMeshSnapshotFn({ data: { graph: deps.graph } }),
      getSessionInfoFn(),
    ])
    return { snapshot, session }
  },
  pendingComponent: MeshPending,
  component: MeshPage,
})

function MeshPending() {
  return (
    <div className="flex flex-1 flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-9 w-52" />
      </div>
      <Skeleton className="flex-1 rounded-xl" />
    </div>
  )
}

function MeshPage() {
  const { snapshot, session } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()

  // Local input buffer only for debounced search typing; URL remains source of truth
  const [searchDraft, setSearchDraft] = useState(search.q)
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setSearchDraft(search.q)
  }, [search.q])

  function updateSearch(patch: Partial<MeshSearch>, replace = false) {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace,
    })
  }

  function handleQueryChange(next: string) {
    setSearchDraft(next)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      updateSearch({ q: next }, true)
    }, 200)
  }

  const teams = useMemo(
    () =>
      Array.from(new Set(snapshot.components.map((c) => c.team))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [snapshot.components],
  )

  const depTags = useMemo(
    () => snapshot.tags.filter((t) => t.scope === 'dependency'),
    [snapshot.tags],
  )

  const nodeTags = useMemo(
    () => snapshot.tags.filter((t) => t.scope === 'node'),
    [snapshot.tags],
  )

  const teamOptions = useMemo(
    () => teams.map((team) => ({ value: team, label: team })),
    [teams],
  )

  const depTagOptions = useMemo(
    () =>
      depTags.map((tag) => ({
        value: tag.slug,
        label: tag.name,
        color: tag.color,
      })),
    [depTags],
  )

  const nodeTagOptions = useMemo(
    () =>
      nodeTags.map((tag) => ({
        value: tag.slug,
        label: tag.name,
        color: tag.color,
      })),
    [nodeTags],
  )

  const selectedComponent = useMemo(
    () =>
      search.selected
        ? (snapshot.components.find((c) => c.slug === search.selected) ?? null)
        : null,
    [snapshot.components, search.selected],
  )

  const selectedEdgePair = useMemo(() => {
    if (!search.edge || !search.edge.includes(':')) return null
    const [srcSlug, tgtSlug] = search.edge.split(':')
    if (!srcSlug || !tgtSlug) return null
    const source = snapshot.components.find((c) => c.slug === srcSlug) ?? null
    const target = snapshot.components.find((c) => c.slug === tgtSlug) ?? null
    if (!source || !target) return null
    return { source, target }
  }, [snapshot.components, search.edge])

  function resetFilters() {
    updateSearch({
      q: '',
      team: 'all',
      mode: 'all',
      display: 'dim',
      events: 'all',
      depTag: 'all',
      nodeTag: 'all',
    })
  }

  const activeFilterCount =
    (search.q.trim() ? 1 : 0) +
    (parseMultiFilter(search.team).length > 0 ? 1 : 0) +
    (search.mode !== MESH_SEARCH_DEFAULTS.mode ? 1 : 0) +
    (search.display !== MESH_SEARCH_DEFAULTS.display ? 1 : 0) +
    (search.events !== MESH_SEARCH_DEFAULTS.events ? 1 : 0) +
    (parseMultiFilter(search.depTag).length > 0 ? 1 : 0) +
    (parseMultiFilter(search.nodeTag).length > 0 ? 1 : 0)

  const activeOutageCount = snapshot.events.filter(
    (e) => e.status === 'active' && e.kind === 'outage',
  ).length
  const plannedDowntimeCount =
    snapshot.events.filter(
      (e) => e.status !== 'resolved' && e.kind === 'planned_downtime',
    ).length +
    snapshot.tagScheduleEval.items.filter(
      (s) => s.phase === 'active' || s.phase === 'upcoming',
    ).length
  const impactedMonitoredCount = snapshot.propagation.impactedMonitoredIds.length

  const segmentedItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  const filterControls = (
    <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:gap-2.5">
      <div className="relative w-full md:w-52">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={searchDraft}
          onChange={(e) => handleQueryChange(e.target.value)}
          placeholder="Search components..."
          className="h-10 pl-8 md:h-9"
          aria-label="Search components"
        />
      </div>

      <MultiSelectFilter
        options={teamOptions}
        value={search.team}
        onChange={(value) => updateSearch({ team: value })}
        allLabel="All teams"
        pluralNoun="teams"
        ariaLabel="Filter by teams"
        className="w-full md:w-44"
      />

      <ToggleGroup
        type="single"
        variant="outline"
        value={search.mode}
        onValueChange={(val) => {
          if (val) updateSearch({ mode: val as MeshMode })
        }}
        className="w-full justify-start md:w-auto"
        aria-label="Focus mode"
      >
        <ToggleGroupItem value="all" className={segmentedItemClass}>
          All
        </ToggleGroupItem>
        <ToggleGroupItem value="monitored" className={segmentedItemClass}>
          My slice
        </ToggleGroupItem>
        <ToggleGroupItem value="only_mine" className={segmentedItemClass}>
          Only mine
        </ToggleGroupItem>
        <ToggleGroupItem value="impacted" className={segmentedItemClass}>
          Impacted
        </ToggleGroupItem>
      </ToggleGroup>

      <ToggleGroup
        type="single"
        variant="outline"
        value={search.display}
        onValueChange={(val) => {
          if (val) updateSearch({ display: val as MeshDisplay })
        }}
        className="w-full justify-start md:w-auto"
        aria-label="Non-matching nodes behavior"
      >
        <ToggleGroupItem value="dim" className={segmentedItemClass}>
          Dim
        </ToggleGroupItem>
        <ToggleGroupItem value="hide" className={segmentedItemClass}>
          Hide
        </ToggleGroupItem>
      </ToggleGroup>

      <ToggleGroup
        type="single"
        variant="outline"
        value={search.events}
        onValueChange={(val) => {
          if (val) updateSearch({ events: val as MeshEventFilter })
        }}
        className="w-full justify-start md:w-auto"
        aria-label="Event visibility"
      >
        <ToggleGroupItem value="all" className={segmentedItemClass}>
          All events
        </ToggleGroupItem>
        <ToggleGroupItem value="active" className={segmentedItemClass}>
          Outages
        </ToggleGroupItem>
        <ToggleGroupItem value="planned" className={segmentedItemClass}>
          Planned
        </ToggleGroupItem>
      </ToggleGroup>

      <MultiSelectFilter
        options={depTagOptions}
        value={search.depTag}
        onChange={(value) => updateSearch({ depTag: value })}
        allLabel="All dep tags"
        pluralNoun="dep tags"
        ariaLabel="Filter by dependency tags"
        className="w-full md:w-40"
      />

      <MultiSelectFilter
        options={nodeTagOptions}
        value={search.nodeTag}
        onChange={(value) => updateSearch({ nodeTag: value })}
        allLabel="All node tags"
        pluralNoun="node tags"
        ariaLabel="Filter by node tags"
        className="w-full md:w-40"
      />

      {activeFilterCount > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label="Reset filters"
              onClick={resetFilters}
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reset filters</TooltipContent>
        </Tooltip>
      )}
    </div>
  )

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-[480px] flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-card/60 px-3 py-2.5 md:px-5">
        <div className="hidden md:block">{filterControls}</div>

        {/* Mobile filter trigger */}
        <div className="flex flex-1 items-center gap-2 md:hidden">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchDraft}
              onChange={(e) => handleQueryChange(e.target.value)}
              placeholder="Search components..."
              className="h-11 pl-8"
              aria-label="Search components"
            />
          </div>
          <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
            <SheetTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="relative h-11 w-11 shrink-0"
                aria-label="Open filters"
              >
                <SlidersHorizontal className="h-4 w-4" />
                {activeFilterCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                    {activeFilterCount}
                  </span>
                )}
              </Button>
            </SheetTrigger>
            <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto">
              <SheetHeader>
                <SheetTitle>Mesh Filters</SheetTitle>
              </SheetHeader>
              <div className="p-4">{filterControls}</div>
            </SheetContent>
          </Sheet>
        </div>

        {/* Live impact summary pills */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {activeOutageCount > 0 && (
            <button
              type="button"
              onClick={() =>
                updateSearch({
                  events: search.events === 'active' ? 'all' : 'active',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition-opacity hover:opacity-85"
              style={{
                color: 'var(--status-outage)',
                backgroundColor: 'var(--status-outage-bg)',
              }}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              {activeOutageCount} active outage{activeOutageCount === 1 ? '' : 's'}
            </button>
          )}
          {plannedDowntimeCount > 0 && (
            <button
              type="button"
              onClick={() =>
                updateSearch({
                  events: search.events === 'planned' ? 'all' : 'planned',
                })
              }
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium transition-opacity hover:opacity-85"
              style={{
                color: 'var(--status-planned)',
                backgroundColor: 'var(--status-planned-bg)',
              }}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              {plannedDowntimeCount} planned
            </button>
          )}
          {impactedMonitoredCount > 0 && (
            <Badge
              variant="outline"
              className="cursor-pointer gap-1"
              onClick={() =>
                updateSearch({
                  mode: search.mode === 'monitored' ? 'all' : 'monitored',
                })
              }
            >
              {impactedMonitoredCount} watched affected
            </Badge>
          )}
          <GraphJsonDialog
            snapshot={snapshot}
            user={session.user}
            onImported={async () => {
              await router.invalidate()
            }}
          />
        </div>
      </div>

      {/* Interactive Dependency Mesh */}
      <div className="relative min-h-0 w-full flex-1">
        <div className="absolute inset-0">
          <MeshCanvas
            snapshot={snapshot}
            search={search}
            canEditLayout={canManageTags(session.user)}
            onSelectSlug={(slug) => updateSearch({ selected: slug, edge: '' })}
            onSelectEdge={(edgeSlugKey) =>
              updateSearch({ edge: edgeSlugKey, selected: '' })
            }
            onResetFilters={resetFilters}
            onMutated={async () => {
              await router.invalidate()
            }}
          />
        </div>
      </div>

      <ComponentDetailSheet
        component={selectedComponent}
        snapshot={snapshot}
        user={session.user}
        onClose={() => updateSearch({ selected: '' })}
        onSelectComponent={(slug) => updateSearch({ selected: slug, edge: '' })}
        onMutated={async () => {
          await router.invalidate()
        }}
      />

      <EdgeDetailSheet
        source={selectedEdgePair?.source ?? null}
        target={selectedEdgePair?.target ?? null}
        snapshot={snapshot}
        user={session.user}
        onClose={() => updateSearch({ edge: '' })}
        onSelectComponent={(slug) => updateSearch({ selected: slug, edge: '' })}
        onSelectEdge={(edgeSlugKey) =>
          updateSearch({ edge: edgeSlugKey, selected: '' })
        }
        onMutated={async () => {
          await router.invalidate()
        }}
      />
    </div>
  )
}
