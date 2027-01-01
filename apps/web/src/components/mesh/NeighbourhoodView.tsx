import { useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { History, Info, Map as MapIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  HEALTH_COLORS,
  HEALTH_LABELS,
  type LinkTagOption,
  type NeighbourCard,
  type Neighbourhood,
  type NeighbourLink,
} from '@/domain/mesh-navigation'
import { formatMultiFilter } from '@/domain/schema'
import { cn } from '@/lib/utils'
import { ChipContent, ColorDot, FilterChip } from './FilterChip'
import { cardKey, linkTags, linkTypes, NeighbourhoodLinks } from './NeighbourhoodLinks'
import { ProblemBadges } from './ProblemBadges'

const RANGES = [
  { value: '1', label: '1', steps: 1 },
  { value: '2', label: '2', steps: 2 },
  { value: 'all', label: 'All', steps: Infinity },
] as const
export type NeighbourhoodRange = (typeof RANGES)[number]['value']

export function rangeSteps(range: NeighbourhoodRange): number {
  return RANGES.find((r) => r.value === range)!.steps
}

export function NeighbourhoodControls({
  range,
  onRangeChange,
  tagOptions,
  onToggleTag,
  onClearTags,
  onShowMap,
  graph,
  slugs,
}: {
  readonly range: NeighbourhoodRange
  readonly onRangeChange: (range: NeighbourhoodRange) => void
  readonly tagOptions: ReadonlyArray<LinkTagOption>
  readonly onToggleTag: (option: LinkTagOption) => void
  readonly onClearTags: () => void
  readonly onShowMap: () => void
  readonly graph: string
  /** Components on screen. */
  readonly slugs: ReadonlyArray<string>
}) {
  return (
    <>
      <Button variant="outline" size="sm" className="h-9 shrink-0 side:justify-start" onClick={onShowMap}>
        <MapIcon className="h-4 w-4" />
        Map
      </Button>
      <Button variant="outline" size="sm" className="h-9 shrink-0 side:justify-start" asChild>
        <Link to="/history" search={{ graph, node: formatMultiFilter(slugs) }}>
          <History className="h-4 w-4" />
          History
        </Link>
      </Button>
      <span id="mesh-steps" className="sr-only text-xs whitespace-nowrap text-muted-foreground side:not-sr-only side:mt-2">
        Steps away
      </span>
      <ToggleGroup
        type="single"
        variant="outline"
        className="shrink-0 side:w-full"
        aria-labelledby="mesh-steps"
        value={range}
        onValueChange={(v) => {
          const next = RANGES.find((r) => r.value === v)
          if (next) onRangeChange(next.value)
        }}
      >
        {RANGES.map((r) => (
          <ToggleGroupItem
            key={r.value}
            value={r.value}
            className="min-w-10 text-xs side:flex-1 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
          >
            {r.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {tagOptions.length > 0 && (
        <div
          role="group"
          aria-label="Links"
          className="ml-1 flex shrink-0 gap-1.5 side:mt-2 side:ml-0 side:flex-col side:gap-0.5"
        >
          <span aria-hidden className="mb-1 hidden text-xs text-muted-foreground side:block">
            Links
          </span>
          <FilterChip row active={!tagOptions.some((o) => o.selected)} onClick={onClearTags}>
            All links
          </FilterChip>
          {tagOptions.map((o) => (
            <FilterChip key={o.tag.id} row active={o.selected} onClick={() => onToggleTag(o)}>
              <ChipContent
                row
                color={o.tag.color}
                name={o.tag.name}
                count={o.count}
                active={o.selected}
              />
            </FilterChip>
          ))}
        </div>
      )}
    </>
  )
}

/** One component with what it needs above and what needs it below. */
export function NeighbourhoodView({
  neighbourhood,
  filtered,
  onOpen,
  onOpenLink,
  onDetails,
}: {
  readonly neighbourhood: Neighbourhood
  /** Only links with some tags are shown. */
  readonly filtered: boolean
  readonly onOpen: (slug: string) => void
  readonly onOpenLink: (link: NeighbourLink) => void
  readonly onDetails: (slug: string) => void
}) {
  const [activeCard, setActiveCard] = useState<string | null>(null)
  const { levels, links } = neighbourhood

  return (
    <div className="h-full overflow-y-auto">
      <div className="relative mx-auto max-w-5xl p-3 md:p-5">
        <NeighbourhoodLinks
          neighbourhood={neighbourhood}
          activeCard={activeCard}
          onOpenLink={onOpenLink}
        />
        {levels.map((cards) => {
          const { level } = cards[0]!
          return level === 0 ? (
            <CentreCard key={level} card={cards[0]!} onActive={setActiveCard} onDetails={onDetails}>
              {links.length === 0 && (
                <p className="mt-2 text-sm text-muted-foreground">
                  {filtered ? 'It has no links with the selected tags.' : 'It has no links.'}
                </p>
              )}
            </CentreCard>
          ) : (
            <Level
              key={level}
              level={level}
              cards={cards}
              links={links}
              onOpen={onOpen}
              onOpenLink={onOpenLink}
              onActive={setActiveCard}
            />
          )
        })}
      </div>
    </div>
  )
}

/** Marks the card for the lines, and tells which one is pointed at. */
function cardProps(card: NeighbourCard, onActive: (key: string | null) => void) {
  const key = cardKey(card)
  return {
    'data-card': key,
    onPointerEnter: () => onActive(key),
    onPointerLeave: () => onActive(null),
    onFocus: () => onActive(key),
    onBlur: () => onActive(null),
  }
}

function CentreCard({
  card,
  onActive,
  onDetails,
  children,
}: {
  readonly card: NeighbourCard
  readonly onActive: (key: string | null) => void
  readonly onDetails: (slug: string) => void
  readonly children: ReactNode
}) {
  const { component, dependents, health, hosts, problems } = card.item
  return (
    <div
      {...cardProps(card, onActive)}
      className="relative mx-auto my-6 w-full max-w-sm rounded-xl border-2 border-primary bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <ColorDot color={HEALTH_COLORS[health]} />
        <h1 className="min-w-0 flex-1 text-base font-semibold break-words">{component.name}</h1>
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
          HEALTH_LABELS[health],
          component.team,
          ...(hosts.length > 0 ? [`on ${hosts.map((h) => h.name).join(', ')}`] : []),
        ].join(' · ')}
      </p>
      {problems.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {problems.map((problem) => (
            <li key={problem.tag.id} className="text-xs text-muted-foreground">
              <ProblemBadges problems={[problem]} />
              <p className="mt-1 break-words whitespace-pre-line">{problem.reason}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-sm">
        {dependents === 0
          ? 'Nothing depends on it.'
          : `If it goes down, it can affect ${dependents} component${dependents === 1 ? '' : 's'}.`}
      </p>
      {children}
    </div>
  )
}

function Level({
  level,
  cards,
  links,
  onOpen,
  onOpenLink,
  onActive,
}: {
  readonly level: number
  readonly cards: ReadonlyArray<NeighbourCard>
  readonly links: ReadonlyArray<NeighbourLink>
  readonly onOpen: (slug: string) => void
  readonly onOpenLink: (link: NeighbourLink) => void
  readonly onActive: (key: string | null) => void
}) {
  const title = level < 0 ? 'Needs' : 'Needed by'
  const heading = Math.abs(level) === 1 ? title : `${title}, ${Math.abs(level)} steps away`
  return (
    <section aria-label={heading}>
      <h2 className="relative mx-auto w-fit rounded-full border bg-background px-3 py-1 text-xs text-muted-foreground">
        {heading} · {cards.length}
      </h2>
      <ul className="flex flex-wrap justify-center gap-x-2 gap-y-7 py-6 sm:gap-x-4">
        {cards.map((card) => (
          <NeighbourItem
            key={card.item.component.id}
            card={card}
            links={links}
            onOpen={onOpen}
            onOpenLink={onOpenLink}
            onActive={onActive}
          />
        ))}
      </ul>
    </section>
  )
}

function NeighbourItem({
  card,
  links,
  onOpen,
  onOpenLink,
  onActive,
}: {
  readonly card: NeighbourCard
  readonly links: ReadonlyArray<NeighbourLink>
  readonly onOpen: (slug: string) => void
  readonly onOpenLink: (link: NeighbourLink) => void
  readonly onActive: (key: string | null) => void
}) {
  const { item, level } = card
  // Above the centre: what needs it, down to the centre. Below: everything it needs.
  const listed = links.flatMap((link) => {
    const [self, other] = level < 0 ? [link.from, link.to] : [link.to, link.from]
    const isListed =
      cardKey(self) === cardKey(card) &&
      (level < 0 ? other.level >= level && other.level <= 0 : other.level <= level)
    return isListed ? { link, other } : []
  })
  return (
    <li
      {...cardProps(card, onActive)}
      className="relative flex w-[calc(50%-0.25rem)] flex-col rounded-lg border bg-card hover:border-primary sm:w-52"
    >
      <button
        type="button"
        onClick={() => onOpen(item.component.slug)}
        className="flex min-h-11 w-full flex-1 items-center gap-2 rounded-t-lg px-3 py-2 text-left"
      >
        <ColorDot color={HEALTH_COLORS[item.health]} />
        <span className="min-w-0 flex-1 text-sm leading-tight font-medium break-words">
          {item.component.name}
          {item.problems.length > 0 && (
            <span className="mt-1.5 block">
              <ProblemBadges problems={item.problems} />
            </span>
          )}
        </span>
        <span className="sr-only">{HEALTH_LABELS[item.health]}</span>
        {item.downstream.length > 0 && (
          <span
            className="text-xs text-muted-foreground tabular-nums"
            title={`Needed by ${item.downstream.length}`}
          >
            ↓{item.downstream.length}
          </span>
        )}
      </button>
      {listed.map(({ link, other }) => (
        <button
          key={cardKey(other)}
          type="button"
          title={link.isContext ? 'Has none of the selected tags. Open the link' : 'Open the link'}
          onClick={() => onOpenLink(link)}
          className={cn(
            'flex min-h-9 w-full flex-wrap items-center gap-x-2 border-t px-3 py-1.5 text-left text-xs text-muted-foreground last:rounded-b-lg hover:bg-accent hover:text-foreground md:min-h-7 md:py-1',
            link.isContext && 'opacity-55',
          )}
        >
          {linkTags(link).map((t) => (
            <span key={t.id} className="inline-flex items-center gap-1 text-foreground">
              {t.color && <ColorDot color={t.color} />}
              {t.name}
            </span>
          ))}
          <span>{linkTypes(link)}</span>
          {other.level !== 0 && (
            <span>
              {level < 0 ? 'for' : 'from'} {other.item.component.name}
            </span>
          )}
        </button>
      ))}
    </li>
  )
}
