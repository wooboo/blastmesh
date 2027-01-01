import { useEffect, useMemo, useState } from 'react'
import { createFileRoute, stripSearchParams } from '@tanstack/react-router'
import { History } from 'lucide-react'
import { HistoryRangePicker } from '@/components/history/HistoryRangePicker'
import { HistorySectionCard } from '@/components/history/HistorySectionCard'
import { ColorDot, FilterChip } from '@/components/mesh/FilterChip'
import { MultiSelectFilter } from '@/components/MultiSelectFilter'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { isMeasurementKey } from '@/domain/history'
import { resolveHistoryRange } from '@/domain/history-timeline'
import { buildHistoryView, listHistorySubjects, type MeshHistory } from '@/domain/mesh-history'
import { buildMeshIndex, filterMesh, listFacetOptions } from '@/domain/mesh-navigation'
import {
  formatMultiFilter,
  HISTORY_SEARCH_DEFAULTS,
  historySearchValidator,
  parseMultiFilter,
  type HistorySearch,
} from '@/domain/schema'
import { parseLocalDateTimeInput, toLocalDateTimeInput } from '@/lib/history-format'
import { useRealtime } from '@/lib/realtime'
import { cn } from '@/lib/utils'
import { getMeshHistoryFn, getMeshSnapshotFn } from '@/server/functions'

const REFRESH_MS = 60_000
const GROUP_LABEL = 'hidden w-20 shrink-0 text-xs text-muted-foreground md:inline'

export const Route = createFileRoute('/history')({
  validateSearch: historySearchValidator,
  search: {
    middlewares: [stripSearchParams(HISTORY_SEARCH_DEFAULTS)],
  },
  loaderDeps: ({ search }) => ({ graph: search.graph }),
  loader: async ({ deps }) => ({
    snapshot: await getMeshSnapshotFn({ data: { graph: deps.graph } }),
  }),
  pendingComponent: () => (
    <div className="mx-auto w-full max-w-6xl space-y-3 p-4 md:p-6">
      <Skeleton className="h-9 w-52" />
      <Skeleton className="h-32 rounded-lg" />
      <Skeleton className="h-64 rounded-lg" />
    </div>
  ),
  component: HistoryPage,
})

const parseChosen = (raw: string) => (raw === 'none' ? [] : parseMultiFilter(raw))
const formatChosen = (values: ReadonlyArray<string>) =>
  values.length === 0 ? 'none' : formatMultiFilter(values)

/** The history of the whole graph for the period in the URL. */
function useMeshHistory(search: HistorySearch, measurements: string) {
  const { paused } = useRealtime()
  const [history, setHistory] = useState<MeshHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { graph, range, from, to } = search

  useEffect(() => {
    let isCurrent = true
    async function load() {
      const period = resolveHistoryRange(
        range,
        Date.now(),
        parseLocalDateTimeInput(from),
        parseLocalDateTimeInput(to),
      )
      try {
        const next = await getMeshHistoryFn({
          data: { graph, ...period, measurements: measurements.split(',').filter(Boolean) },
        })
        if (!isCurrent) return
        setHistory(next)
        setError(null)
      } catch (err) {
        if (isCurrent) setError(err instanceof Error ? err.message : 'Failed to load the history.')
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!paused && !document.hidden) void load()
    }, REFRESH_MS)
    return () => {
      isCurrent = false
      clearInterval(timer)
    }
  }, [graph, range, from, to, measurements, paused])

  return { history, error }
}

function HistoryPage() {
  const { snapshot } = Route.useLoaderData()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()

  function update(patch: Partial<HistorySearch>) {
    void navigate({ search: (prev) => ({ ...prev, ...patch }), replace: true })
  }

  const tagSlugs = useMemo(() => parseChosen(search.tag), [search.tag])
  const fieldKeys = useMemo(() => parseChosen(search.field), [search.field])
  const { history, error } = useMeshHistory(
    search,
    fieldKeys.filter(isMeasurementKey).sort().join(','),
  )

  const index = useMemo(() => buildMeshIndex(snapshot), [snapshot])
  const { node, nodeTag, host, team } = search
  const components = useMemo(() => {
    const chosen = new Set(parseMultiFilter(node))
    return filterMesh(index.items, { health: 'all', nodeTag, host, team })
      .map((i) => i.component)
      .filter((c) => chosen.size === 0 || chosen.has(c.slug))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [index, node, nodeTag, host, team])
  const facets = (['nodeTag', 'host', 'team'] as const).map((key) => ({
    key,
    options: listFacetOptions(index, snapshot.tags, { health: 'all', nodeTag, host, team }, key),
  }))
  const facetNames = {
    nodeTag: { all: 'Any tag', plural: 'tags' },
    host: { all: 'Any host', plural: 'hosts' },
    team: { all: 'Any team', plural: 'teams' },
  }

  const subjects = useMemo(
    () =>
      history
        ? listHistorySubjects(history, snapshot.tags, snapshot.customFields)
        : { tags: [], fields: [] },
    [history, snapshot.tags, snapshot.customFields],
  )
  const view = useMemo(
    () =>
      history &&
      buildHistoryView({
        history,
        components,
        tags: snapshot.tags,
        fieldDefs: snapshot.customFields,
        tagSlugs,
        fieldKeys,
        groupBy: search.groupBy,
        hideAbsent: search.absent === 'hide',
        onlyChanged: search.changed,
      }),
    [
      history,
      components,
      snapshot.tags,
      snapshot.customFields,
      tagSlugs,
      fieldKeys,
      search.groupBy,
      search.absent,
      search.changed,
    ],
  )
  const shownCount = components.length - (view?.hidden ?? 0)
  const isCustom = search.range === 'custom'

  function setCustomRange(patch: { from?: string; to?: string }) {
    update({
      range: 'custom',
      from: isCustom ? search.from : history ? toLocalDateTimeInput(history.startMs) : '',
      to: isCustom ? search.to : history ? toLocalDateTimeInput(history.endMs) : '',
      ...patch,
    })
  }

  function toggleTag(slug: string) {
    update({
      tag: formatChosen(
        tagSlugs.includes(slug) ? tagSlugs.filter((t) => t !== slug) : [...tagSlugs, slug],
      ),
    })
  }

  return (
    <div data-history className="mx-auto w-full max-w-6xl space-y-3 p-4 md:p-6">
      <h1 className="text-xl font-semibold tracking-tight">History</h1>

      <HistoryRangePicker
        preset={search.range}
        from={isCustom ? search.from : history ? toLocalDateTimeInput(history.startMs) : ''}
        to={isCustom ? search.to : history ? toLocalDateTimeInput(history.endMs) : ''}
        onPresetChange={(range) => update({ range, from: '', to: '' })}
        onFromChange={(from) => setCustomRange({ from })}
        onToChange={(to) => setCustomRange({ to })}
      />

      <div
        role="group"
        aria-labelledby="history-components"
        className="grid grid-cols-2 items-center gap-2 md:flex"
      >
        <span id="history-components" className={GROUP_LABEL}>
          Components
        </span>
        <MultiSelectFilter
          options={index.items
            .map((i) => ({ value: i.component.slug, label: i.component.name }))
            .sort((a, b) => a.label.localeCompare(b.label))}
          value={node}
          onChange={(value) => update({ node: value })}
          allLabel="All components"
          pluralNoun="components"
          ariaLabel="Choose components"
          searchable
          className="md:min-w-44"
        />
        {facets.map((f) => (
          <MultiSelectFilter
            key={f.key}
            options={f.options}
            value={search[f.key]}
            onChange={(value) => update({ [f.key]: value })}
            allLabel={facetNames[f.key].all}
            pluralNoun={facetNames[f.key].plural}
            ariaLabel={`Filter components by ${f.key === 'nodeTag' ? 'tag' : f.key}`}
            className="md:min-w-32"
          />
        ))}
      </div>

      <div
        role="group"
        aria-labelledby="history-subjects"
        className="flex gap-1.5 overflow-x-auto [scrollbar-width:none] md:flex-wrap"
      >
        <span id="history-subjects" className={cn(GROUP_LABEL, 'self-center')}>
          Show
        </span>
        <MultiSelectFilter
          options={subjects.fields}
          value={search.field === 'none' ? 'all' : search.field}
          onChange={(value) => update({ field: value === 'all' ? 'none' : value })}
          allLabel="Properties"
          pluralNoun="properties"
          ariaLabel="Choose properties"
          searchable
          className="h-9 shrink-0 rounded-full md:h-7"
        />
        {subjects.tags.map((t) => (
          <FilterChip
            key={t.value}
            active={tagSlugs.includes(t.value)}
            onClick={() => toggleTag(t.value)}
          >
            {t.color && <ColorDot color={t.color} />}
            {t.label}
          </FilterChip>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          aria-label="Group rows by"
          value={search.groupBy}
          onValueChange={(v) => {
            if (v === 'subject' || v === 'component') update({ groupBy: v })
          }}
        >
          {(['subject', 'component'] as const).map((v) => (
            <ToggleGroupItem
              key={v}
              value={v}
              className="px-2.5 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
            >
              {v === 'subject' ? 'By tag' : 'By component'}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Label className="min-h-9 gap-2 text-xs font-normal md:min-h-0">
          <Switch
            checked={search.absent === 'hide'}
            onCheckedChange={(on) => update({ absent: on ? 'hide' : 'show' })}
          />
          Hide components that never had it
        </Label>
        <Label className="min-h-9 gap-2 text-xs font-normal md:min-h-0">
          <Switch
            checked={search.changed}
            onCheckedChange={(on) => update({ changed: on })}
          />
          Only what changed
        </Label>
        {view && (
          <span role="status" className="text-muted-foreground md:ml-auto">
            {shownCount} of {components.length} components
          </span>
        )}
      </div>

      {error && (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </p>
      )}

      {!history || !view ? (
        !error && <Skeleton className="h-64 rounded-lg" />
      ) : view.sections.length === 0 ? (
        <div className="flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
          <History className="h-5 w-5 opacity-60" />
          {tagSlugs.length + fieldKeys.length === 0
            ? 'Choose a tag or a property to see its history.'
            : search.changed
              ? 'Nothing changed in this period.'
              : 'No component had any of this in this period.'}
        </div>
      ) : (
        <div className="space-y-3">
          {view.sections.map((section) => (
            <HistorySectionCard
              key={section.key}
              section={section}
              groupBy={search.groupBy}
              graph={search.graph}
              period={history}
            />
          ))}
        </div>
      )}
    </div>
  )
}
