import { useState } from 'react'
import { Info, Map as MapIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  HEALTH_COLORS,
  HEALTH_LABELS,
  neighbourLevels,
  type MeshIndex,
  type MeshItem,
} from '@/domain/mesh-navigation'
import { ColorDot } from './FilterChip'

const STEPS = [
  { value: '1', label: '1', steps: 1 },
  { value: '2', label: '2', steps: 2 },
  { value: 'all', label: 'All', steps: Infinity },
] as const

/** One component with what it needs above and what needs it below. */
export function NeighbourhoodView({
  index,
  item,
  onOpen,
  onShowMap,
  onDetails,
}: {
  readonly index: MeshIndex
  readonly item: MeshItem
  readonly onOpen: (slug: string) => void
  readonly onShowMap: () => void
  readonly onDetails: (slug: string) => void
}) {
  const [range, setRange] = useState<(typeof STEPS)[number]['value']>('1')
  const steps = STEPS.find((s) => s.value === range)!.steps
  const upstream = neighbourLevels(index, item, 'upstream', steps)
  const downstream = neighbourLevels(index, item, 'downstream', steps)
  const { component, dependents } = item

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b bg-card/60 px-3 py-2 md:px-5">
        <Button variant="outline" size="sm" className="h-9" onClick={onShowMap}>
          <MapIcon className="h-4 w-4" />
          Map
        </Button>
        <div className="flex items-center gap-2">
          <span id="mesh-steps" className="text-xs text-muted-foreground">
            Steps away
          </span>
          <ToggleGroup
            type="single"
            variant="outline"
            aria-labelledby="mesh-steps"
            value={range}
            onValueChange={(v) => {
              const next = STEPS.find((s) => s.value === v)
              if (next) setRange(next.value)
            }}
          >
            {STEPS.map((s) => (
              <ToggleGroupItem
                key={s.value}
                value={s.value}
                className="min-w-10 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
              >
                {s.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="relative mx-auto max-w-5xl p-3 md:p-5">
          <div aria-hidden className="absolute inset-y-6 left-1/2 w-px bg-border" />
          {upstream
            .map((items, i) => (
              <Level key={i} title="Needs" distance={i + 1} items={items} onOpen={onOpen} />
            ))
            .reverse()}
          <div className="relative mx-auto my-2 w-full max-w-sm rounded-xl border-2 border-primary bg-card p-4">
            <div className="flex items-center gap-2">
              <ColorDot color={HEALTH_COLORS[item.health]} />
              <h1 className="min-w-0 flex-1 text-base font-semibold break-words">
                {component.name}
              </h1>
              <Button
                variant="outline"
                size="sm"
                className="h-9"
                onClick={() => onDetails(component.slug)}
              >
                <Info className="h-4 w-4" />
                Details
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {[
                HEALTH_LABELS[item.health],
                component.team,
                ...(item.hosts.length > 0
                  ? [`on ${item.hosts.map((h) => h.name).join(', ')}`]
                  : []),
              ].join(' · ')}
            </p>
            <p className="mt-2 text-sm">
              {dependents === 0
                ? 'Nothing depends on it.'
                : `If it goes down, it can affect ${dependents} component${dependents === 1 ? '' : 's'}.`}
            </p>
          </div>
          {downstream.map((items, i) => (
            <Level key={i} title="Needed by" distance={i + 1} items={items} onOpen={onOpen} />
          ))}
        </div>
      </div>
    </div>
  )
}

function Level({
  title,
  distance,
  items,
  onOpen,
}: {
  readonly title: string
  readonly distance: number
  readonly items: ReadonlyArray<MeshItem>
  readonly onOpen: (slug: string) => void
}) {
  const heading = distance === 1 ? title : `${title}, ${distance} steps away`
  return (
    <section aria-label={heading} className="relative">
      <h2 className="mx-auto w-fit rounded-full border bg-background px-3 py-1 text-xs text-muted-foreground">
        {heading} · {items.length}
      </h2>
      <ul className="flex flex-wrap justify-center gap-2 py-3">
        {items.map((i) => (
          <li key={i.component.id} className="flex w-[calc(50%-0.25rem)] sm:w-52">
            <button
              type="button"
              onClick={() => onOpen(i.component.slug)}
              className="flex min-h-12 w-full items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left hover:border-primary"
            >
              <ColorDot color={HEALTH_COLORS[i.health]} />
              <span className="min-w-0 flex-1 text-sm leading-tight font-medium break-words">
                {i.component.name}
              </span>
              <span className="sr-only">{HEALTH_LABELS[i.health]}</span>
              {i.downstream.length > 0 && (
                <span
                  className="text-xs text-muted-foreground tabular-nums"
                  title={`Needed by ${i.downstream.length}`}
                >
                  ↓{i.downstream.length}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
