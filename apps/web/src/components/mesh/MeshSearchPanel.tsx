import type { KeyboardEvent } from 'react'
import { Map as MapIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  FACET_LABELS,
  HEALTH_COLORS,
  HEALTH_LABELS,
  type FacetKey,
  type FacetOption,
  type SearchHit,
} from '@/domain/mesh-navigation'
import { ColorDot, FacetChip } from './FilterChip'
import { ProblemBadges } from './ProblemBadges'

/** Arrow keys walk through the results. */
function moveFocus(e: KeyboardEvent<HTMLUListElement>) {
  const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
  if (step === 0) return
  e.preventDefault()
  const rows = [...e.currentTarget.querySelectorAll('button')]
  rows[rows.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus()
}

/** Filters and results under the search box. */
export function MeshSearchPanel({
  query,
  facets,
  hits,
  narrowed,
  onToggle,
  onOpen,
  onShowOnMap,
}: {
  readonly query: string
  readonly facets: ReadonlyArray<{
    readonly key: FacetKey
    readonly options: ReadonlyArray<FacetOption>
  }>
  readonly hits: ReadonlyArray<SearchHit>
  /** A query or a filter is set, so the map would show less than everything. */
  readonly narrowed: boolean
  readonly onToggle: (option: FacetOption) => void
  readonly onOpen: (slug: string) => void
  readonly onShowOnMap: () => void
}) {
  // While typing, only the filters in use stay, so the results move up.
  const visibleFacets = facets
    .map((f) => ({ ...f, options: query ? f.options.filter((o) => o.selected) : f.options }))
    .filter((f) => f.options.length > 0)

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-4 p-3 md:p-5">
        {visibleFacets.map((f) => (
          <section key={f.key} aria-label={`Filter by ${FACET_LABELS[f.key].toLowerCase()}`}>
            <h2 className="mb-1.5 text-xs text-muted-foreground">{FACET_LABELS[f.key]}</h2>
            <div className="flex flex-wrap gap-1.5">
              {f.options.map((o) => (
                <FacetChip key={o.value} option={o} onToggle={onToggle} />
              ))}
            </div>
          </section>
        ))}

        {narrowed && hits.length > 0 && (
          <Button className="h-11 w-full md:h-9 md:w-auto" onClick={onShowOnMap}>
            <MapIcon className="h-4 w-4" />
            Show {hits.length === 1 ? 'it' : `these ${hits.length}`} on the map
          </Button>
        )}

        <section aria-label="Components">
          <h2 role="status" className="text-xs text-muted-foreground">
            {hits.length === 0
              ? 'Nothing matches. Try fewer words or filters.'
              : `${hits.length} component${hits.length === 1 ? '' : 's'}${query ? '' : ', most urgent first'}`}
          </h2>
          <ul onKeyDown={moveFocus} className="-mx-2 mt-1">
            {hits.map(({ item, reason }) => (
              <li key={item.component.id}>
                <button
                  type="button"
                  onClick={() => onOpen(item.component.slug)}
                  className="flex min-h-12 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <ColorDot color={HEALTH_COLORS[item.health]} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {item.component.name}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {reason ?? item.component.team}
                    </span>
                  </span>
                  <ProblemBadges problems={item.problems} />
                  <span className="sr-only">{HEALTH_LABELS[item.health]}</span>
                  <span
                    className="shrink-0 text-xs text-muted-foreground tabular-nums"
                    title={`Needs ${item.upstream.length}, needed by ${item.downstream.length}`}
                  >
                    ↑{item.upstream.length} ↓{item.downstream.length}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
