import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, stripSearchParams, useRouter } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { GraphJsonDialog } from '@/components/GraphJsonDialog'
import { MultiSelectFilter } from '@/components/MultiSelectFilter'
import { ComponentDetailSheet } from '@/components/mesh/ComponentDetailSheet'
import { EdgeDetailSheet } from '@/components/mesh/EdgeDetailSheet'
import { FacetChip, FilterChip } from '@/components/mesh/FilterChip'
import { MeshCanvas } from '@/components/mesh/MeshCanvas'
import { MeshSearchPanel } from '@/components/mesh/MeshSearchPanel'
import { NeighbourhoodView } from '@/components/mesh/NeighbourhoodView'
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
  buildMeshIndex,
  FACET_KEYS,
  filterMesh,
  listFacetOptions,
  searchMesh,
  type FacetOption,
} from '@/domain/mesh-navigation'
import {
  formatMultiFilter,
  MESH_SEARCH_DEFAULTS,
  meshSearchValidator,
  parseMultiFilter,
  type MeshDisplay,
  type MeshEventFilter,
  type MeshMode,
  type MeshSearch,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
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

  const [panelOpen, setPanelOpen] = useState(false)
  // What is being typed. It narrows the map only after "Show on the map".
  const [query, setQuery] = useState('')
  const [viewOpen, setViewOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      const typing = (e.target as HTMLElement).closest(
        'input, textarea, select, [contenteditable], [role="dialog"]',
      )
      if (e.key !== '/' || typing || e.ctrlKey || e.metaKey || e.altKey) return
      e.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [])

  function updateSearch(patch: Partial<MeshSearch>, replace = false) {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace,
    })
  }

  const index = useMemo(() => buildMeshIndex(snapshot), [snapshot])
  const facets = useMemo(
    () =>
      FACET_KEYS.map((key) => ({
        key,
        options: listFacetOptions(index, snapshot.tags, search, key),
      })),
    [index, snapshot.tags, search],
  )
  const activeFacets = facets.flatMap((f) => f.options.filter((o) => o.selected))
  const matchIds = useMemo(() => {
    const isNarrowed =
      search.q.trim() !== '' ||
      FACET_KEYS.some((key) => parseMultiFilter(search[key]).length > 0)
    if (!isNarrowed) return null
    return new Set(
      searchMesh(filterMesh(index.items, search), search.q).map((h) => h.item.component.id),
    )
  }, [index, search])
  const hits = useMemo(
    () => (panelOpen ? searchMesh(filterMesh(index.items, search), query) : []),
    [panelOpen, index, search, query],
  )
  const focused = index.bySlug.get(search.focus) ?? null

  // One tap away: what is in use from the longer lists, then problems and tags.
  const quickFilters = [
    ...activeFacets.filter((o) => o.key === 'host' || o.key === 'team'),
    ...facets.flatMap((f) =>
      f.key === 'health'
        ? f.options.filter((o) => o.selected || o.value === 'down' || o.value === 'attention')
        : f.key === 'nodeTag'
          ? f.options
          : [],
    ),
  ]

  function toggleFacet(option: FacetOption) {
    const current = parseMultiFilter(search[option.key])
    updateSearch(
      {
        [option.key]: formatMultiFilter(
          option.selected
            ? current.filter((v) => v !== option.value)
            : [...current, option.value],
        ),
      },
      // Trying out filters must not take ten presses of Back to undo.
      true,
    )
  }

  function closePanel() {
    setPanelOpen(false)
    searchInputRef.current?.blur()
  }

  function openPanel() {
    if (panelOpen) return
    setQuery(search.focus ? '' : search.q)
    setPanelOpen(true)
  }

  function openComponent(slug: string) {
    closePanel()
    updateSearch({ focus: slug, selected: '', edge: '' })
  }

  const depTags = useMemo(
    () => snapshot.tags.filter((t) => t.scope === 'dependency'),
    [snapshot.tags],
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

  function resetFacets() {
    updateSearch({ q: '', health: 'all', nodeTag: 'all', host: 'all', team: 'all' })
  }

  function resetView() {
    const { mode, display, events, depTag } = MESH_SEARCH_DEFAULTS
    updateSearch({ mode, display, events, depTag })
  }

  function resetFilters() {
    const { graph: _graph, focus: _focus, selected: _selected, edge: _edge, ...filters } =
      MESH_SEARCH_DEFAULTS
    updateSearch(filters)
  }

  const viewFilterCount =
    (search.mode !== MESH_SEARCH_DEFAULTS.mode ? 1 : 0) +
    (search.display !== MESH_SEARCH_DEFAULTS.display ? 1 : 0) +
    (search.events !== MESH_SEARCH_DEFAULTS.events ? 1 : 0) +
    (parseMultiFilter(search.depTag).length > 0 ? 1 : 0)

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

  const viewControls = (
    <div className="flex flex-col gap-3">
      <ToggleGroup
        type="single"
        variant="outline"
        value={search.mode}
        onValueChange={(val) => {
          if (val) updateSearch({ mode: val as MeshMode })
        }}
        className="w-full justify-start"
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
        className="w-full justify-start"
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
        className="w-full justify-start"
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
        className="w-full"
      />

      {viewFilterCount > 0 && (
        <Button variant="outline" onClick={resetView}>
          <RotateCcw className="h-4 w-4" />
          Reset view
        </Button>
      )}
    </div>
  )

  return (
    <div className="flex h-[calc(100dvh-6.5rem)] flex-col overflow-hidden md:h-[calc(100dvh-3.5rem)] md:min-h-[480px]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-card/60 px-3 py-2.5 md:px-5">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-2">
          {panelOpen && (
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-9 shrink-0 md:h-9"
              aria-label="Close search"
              onClick={closePanel}
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          )}
          <form
            role="search"
            className="relative min-w-0 flex-1 md:max-w-xl"
            onSubmit={(e) => {
              e.preventDefault()
              const first = hits[0]
              if (query.trim() && first) openComponent(first.item.component.slug)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') closePanel()
            }}
          >
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              value={panelOpen ? query : ''}
              onFocus={openPanel}
              onChange={(e) => {
                setPanelOpen(true)
                setQuery(e.target.value)
              }}
              placeholder="Name, tag, host, IP..."
              className="h-11 pr-9 pl-8 md:h-9"
              enterKeyHint="go"
              autoComplete="off"
              aria-label="Find a component"
            />
            {panelOpen && query !== '' && (
              <button
                type="button"
                aria-label="Clear search"
                className="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground hover:text-foreground"
                onClick={() => {
                  setQuery('')
                  searchInputRef.current?.focus()
                }}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </form>
          <Sheet open={viewOpen} onOpenChange={setViewOpen}>
            <SheetTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className={cn(
                  'relative h-11 w-11 shrink-0 md:inline-flex md:h-9 md:w-9',
                  panelOpen && 'hidden',
                )}
                aria-label="View options"
                title="View options"
              >
                <SlidersHorizontal className="h-4 w-4" />
                {viewFilterCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                    {viewFilterCount}
                  </span>
                )}
              </Button>
            </SheetTrigger>
            <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto">
              <SheetHeader>
                <SheetTitle>View options</SheetTitle>
              </SheetHeader>
              <div className="mx-auto w-full max-w-xl p-4">{viewControls}</div>
            </SheetContent>
          </Sheet>
        </div>

        {/* Live impact summary pills */}
        <div
          className={cn(
            'flex flex-wrap items-center gap-1.5 text-xs md:flex',
            panelOpen && 'hidden',
          )}
        >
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

      {!panelOpen && !focused && (
        <div
          role="group"
          aria-label="Filters"
          className="flex items-center gap-1.5 overflow-x-auto border-b bg-card/60 px-3 py-2 [scrollbar-width:none] md:flex-wrap md:px-5"
        >
          <FilterChip active={matchIds === null} onClick={resetFacets}>
            All
          </FilterChip>
          {search.q.trim() !== '' && (
            <FilterChip
              active
              label={`Remove search ${search.q}`}
              onClick={() => updateSearch({ q: '' }, true)}
            >
              “{search.q}”
              <X className="h-3 w-3" />
            </FilterChip>
          )}
          {quickFilters.map((o) => (
            <FacetChip key={`${o.key}:${o.value}`} option={o} onToggle={toggleFacet} />
          ))}
        </div>
      )}

      {/* Interactive Dependency Mesh */}
      {panelOpen ? (
        <MeshSearchPanel
          query={query.trim()}
          facets={facets}
          hits={hits}
          narrowed={query.trim() !== '' || activeFacets.length > 0}
          onToggle={toggleFacet}
          onOpen={openComponent}
          onShowOnMap={() => {
            closePanel()
            updateSearch({ q: query.trim(), focus: '', selected: '', edge: '' })
          }}
        />
      ) : (
        <div className="relative min-h-0 w-full flex-1">
          <div className="absolute inset-0">
            {focused ? (
              <NeighbourhoodView
                key={focused.component.id}
                index={index}
                item={focused}
                onOpen={openComponent}
                onShowMap={() => updateSearch({ focus: '' })}
                onDetails={(slug) => updateSearch({ selected: slug, edge: '' })}
              />
            ) : (
              <MeshCanvas
                snapshot={snapshot}
                search={search}
                matchIds={matchIds}
                canEditLayout={canManageTags(session.user)}
                onFocusSlug={openComponent}
                onSelectEdge={(edgeSlugKey) =>
                  updateSearch({ edge: edgeSlugKey, selected: '' })
                }
                onResetFilters={resetFilters}
                onMutated={async () => {
                  await router.invalidate()
                }}
              />
            )}
          </div>
        </div>
      )}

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
