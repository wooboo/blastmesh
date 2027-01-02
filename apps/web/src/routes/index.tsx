import { useEffect, useMemo, useRef, useState } from 'react'
import { createFileRoute, stripSearchParams, useRouter } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Search,
  X,
} from 'lucide-react'
import { GraphJsonDialog } from '@/components/GraphJsonDialog'
import { ComponentDetailSheet } from '@/components/mesh/ComponentDetailSheet'
import { EdgeDetailSheet } from '@/components/mesh/EdgeDetailSheet'
import { FacetChip, FilterChip } from '@/components/mesh/FilterChip'
import { MeshCanvas } from '@/components/mesh/MeshCanvas'
import { MeshSearchPanel } from '@/components/mesh/MeshSearchPanel'
import {
  NeighbourhoodControls,
  NeighbourhoodView,
  rangeSteps,
  type NeighbourhoodRange,
} from '@/components/mesh/NeighbourhoodView'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  buildMeshIndex,
  buildNeighbourhood,
  FACET_KEYS,
  FACET_LABELS,
  filterMesh,
  filterNeighbourhood,
  listFacetOptions,
  listLinkTagOptions,
  searchMesh,
  type FacetOption,
  type LinkTagOption,
} from '@/domain/mesh-navigation'
import {
  formatMultiFilter,
  MESH_SEARCH_DEFAULTS,
  meshSearchValidator,
  parseMultiFilter,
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
    <div className="flex flex-1 flex-col gap-3 p-4 side:flex-row">
      <div className="flex items-center gap-2 side:w-50 side:flex-col side:items-stretch">
        <Skeleton className="h-9 flex-1 side:flex-none" />
        <Skeleton className="h-9 w-24 side:h-64 side:w-full" />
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
  const [range, setRange] = useState<NeighbourhoodRange>('1')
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
  const neighbourhood = useMemo(() => {
    if (!focused) return null
    const all = buildNeighbourhood(index, focused, rangeSteps(range))
    const selected = parseMultiFilter(search.depTag)
    return {
      shown: selected.length > 0 ? filterNeighbourhood(all, selected) : all,
      tagOptions: listLinkTagOptions(all, snapshot.tags, selected),
    }
  }, [index, focused, range, search.depTag, snapshot.tags])

  // One tap away: problems, tags and what is in use from the longer lists. Search opens the rest.
  const shownFacets = facets
    .map(({ key, options }) => ({
      key,
      options:
        panelOpen || key === 'nodeTag'
          ? options
          : options.filter(
              (o) =>
                o.selected || (key === 'health' && (o.value === 'down' || o.value === 'attention')),
            ),
    }))
    .filter((f) => f.options.length > 0)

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

  function toggleLinkTag({ tag, selected }: LinkTagOption) {
    const current = parseMultiFilter(search.depTag)
    updateSearch(
      {
        depTag: formatMultiFilter(
          selected ? current.filter((v) => v !== tag.slug) : [...current, tag.slug],
        ),
      },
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

  const selectedComponent = useMemo(
    () =>
      search.selected
        ? (snapshot.mesh.components.find((c) => c.slug === search.selected) ?? null)
        : null,
    [snapshot.mesh.components, search.selected],
  )

  const selectedEdgePair = useMemo(() => {
    if (!search.edge || !search.edge.includes(':')) return null
    const [srcSlug, tgtSlug] = search.edge.split(':')
    if (!srcSlug || !tgtSlug) return null
    const source = snapshot.mesh.components.find((c) => c.slug === srcSlug) ?? null
    const target = snapshot.mesh.components.find((c) => c.slug === tgtSlug) ?? null
    if (!source || !target) return null
    return { source, target }
  }, [snapshot.mesh.components, search.edge])

  function resetFacets() {
    updateSearch({ q: '', health: 'all', nodeTag: 'all', host: 'all', team: 'all' })
  }

  function resetFilters() {
    const { graph: _graph, focus: _focus, selected: _selected, edge: _edge, ...filters } =
      MESH_SEARCH_DEFAULTS
    updateSearch(filters)
  }

  const activeOutageCount = snapshot.events.filter(
    (e) => e.status === 'active' && e.kind === 'outage',
  ).length
  const plannedDowntimeCount =
    snapshot.events.filter(
      (e) => e.status !== 'resolved' && e.kind === 'planned_downtime',
    ).length +
    snapshot.tagScheduleEval.items.filter(
      (s) =>
        (s.phase === 'active' || s.phase === 'upcoming') &&
        snapshot.tagSchedules.some((here) => here.id === s.schedule.id),
    ).length
  const impactedMonitoredCount = snapshot.propagation.impactedMonitoredIds.length

  return (
    <div className="flex h-[calc(100dvh-6.5rem)] flex-col overflow-hidden md:h-[calc(100dvh-3.5rem-1px)] md:min-h-[480px] side:flex-row">
      {/* Search and filters: above the map on a phone, beside it on a wide screen,
          because most maps are taller than they are wide. */}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-card/60 px-3 py-2 side:w-56 side:flex-col side:flex-nowrap side:items-stretch side:gap-3 side:border-r side:border-b-0 side:py-3">
        <div className="flex min-w-0 flex-1 basis-40 items-center gap-2 side:flex-none side:basis-auto side:gap-1">
          {panelOpen && (
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-9 shrink-0 md:h-9 side:w-7"
              aria-label="Close search"
              onClick={closePanel}
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
          )}
          <form
            role="search"
            className="relative min-w-0 flex-1"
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
              className={cn('h-11 pr-2 pl-8 md:h-9', panelOpen && query !== '' && 'pr-9')}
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
        </div>

        <div
          role="group"
          aria-label={neighbourhood && !panelOpen ? 'Neighbourhood' : 'Filters'}
          className={cn(
            'order-last flex min-w-0 basis-full items-center gap-1.5 overflow-x-auto [scrollbar-width:none] side:order-none side:-mx-3 side:min-h-0 side:flex-1 side:basis-0 side:flex-col side:items-stretch side:overflow-x-hidden side:overflow-y-auto side:px-3 side:[scrollbar-width:thin]',
            // The phone lists the filters above the results instead.
            panelOpen && 'hidden side:flex',
          )}
        >
          {neighbourhood && !panelOpen ? (
            <NeighbourhoodControls
              range={range}
              onRangeChange={setRange}
              tagOptions={neighbourhood.tagOptions}
              onToggleTag={toggleLinkTag}
              onClearTags={() => updateSearch({ depTag: 'all' }, true)}
              onShowMap={() => updateSearch({ focus: '' })}
              graph={search.graph}
              slugs={neighbourhood.shown.levels.flat().map((c) => c.item.component.slug)}
            />
          ) : (
            <>
              <FilterChip row active={matchIds === null} onClick={resetFacets}>
                All
              </FilterChip>
              {search.q.trim() !== '' && (
                <FilterChip
                  row
                  active
                  label={`Remove search ${search.q}`}
                  onClick={() => updateSearch({ q: '' }, true)}
                >
                  <span className="side:min-w-0 side:flex-1 side:truncate">“{search.q}”</span>
                  <X className="h-3 w-3 shrink-0" />
                </FilterChip>
              )}
              {shownFacets.map((f) => (
                <div
                  key={f.key}
                  role="group"
                  aria-label={FACET_LABELS[f.key]}
                  className={cn(
                    'flex shrink-0 gap-1.5 side:mt-1.5 side:flex-col side:gap-0.5',
                    // In the phone's scrolling row, what is in use from the long lists stays in view.
                    (f.key === 'health' || f.key === 'nodeTag') && 'order-1 side:order-none',
                  )}
                >
                  <span aria-hidden className="mb-0.5 hidden text-xs text-muted-foreground side:block">
                    {FACET_LABELS[f.key]}
                  </span>
                  {f.options.map((o) => (
                    <FacetChip key={o.value} row option={o} onToggle={toggleFacet} />
                  ))}
                </div>
              ))}
            </>
          )}
        </div>

        {/* Live impact summary pills */}
        <div
          className={cn(
            'flex flex-wrap items-center gap-1.5 text-xs side:flex side:border-t side:pt-3',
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

      {/* Interactive Dependency Mesh */}
      {panelOpen ? (
        <MeshSearchPanel
          query={query.trim()}
          facets={facets}
          hits={hits}
          narrowed={query.trim() !== '' || activeFacets.length > 0}
          graph={search.graph}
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
            {neighbourhood ? (
              <NeighbourhoodView
                key={search.focus}
                neighbourhood={neighbourhood.shown}
                filtered={parseMultiFilter(search.depTag).length > 0}
                onOpen={openComponent}
                onOpenLink={({ from, to }) =>
                  updateSearch({
                    edge: `${from.item.component.slug}:${to.item.component.slug}`,
                    selected: '',
                  })
                }
                onDetails={(slug) => updateSearch({ selected: slug, edge: '' })}
              />
            ) : (
              <MeshCanvas
                snapshot={snapshot}
                search={search}
                matchIds={matchIds}
                canEditLayout={canManageTags(session.user)}
                onFocusSlug={openComponent}
                onViewChange={(patch) => updateSearch(patch, true)}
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
        key={
          selectedEdgePair
            ? `${selectedEdgePair.source.id}:${selectedEdgePair.target.id}`
            : 'closed'
        }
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
