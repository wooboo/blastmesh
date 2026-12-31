import { formatMultiFilter, parseMultiFilter } from '@/domain/schema'
import type { NodeTagCount } from '@/domain/tag-filter'
import { cn } from '@/lib/utils'

const chipClass = (active: boolean) =>
  cn(
    'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors md:h-7 md:px-2.5',
    active
      ? 'border-primary bg-primary text-primary-foreground'
      : 'text-foreground hover:bg-accent',
  )

/** One tap per tag. Several selected tags match any of them. */
export function TagFilterBar({
  tags,
  value,
  onChange,
}: {
  readonly tags: ReadonlyArray<NodeTagCount>
  readonly value: string
  readonly onChange: (nextValue: string) => void
}) {
  const selected = parseMultiFilter(value)
  if (tags.length === 0) return null

  return (
    <div
      role="group"
      aria-label="Filter by node tags"
      className="flex items-center gap-1.5 overflow-x-auto border-b bg-card/60 px-3 py-2 [scrollbar-width:none] md:flex-wrap md:px-5"
    >
      <button
        type="button"
        aria-pressed={selected.length === 0}
        onClick={() => onChange('all')}
        className={chipClass(selected.length === 0)}
      >
        All
      </button>
      {tags.map(({ tag, count }) => {
        const active = selected.includes(tag.slug)
        return (
          <button
            key={tag.id}
            type="button"
            aria-pressed={active}
            onClick={() =>
              onChange(
                formatMultiFilter(
                  active
                    ? selected.filter((s) => s !== tag.slug)
                    : [...selected, tag.slug],
                ),
              )
            }
            className={chipClass(active)}
          >
            {tag.color && (
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: tag.color }}
              />
            )}
            {tag.name}
            <span className={active ? 'opacity-70' : 'text-muted-foreground'}>{count}</span>
          </button>
        )
      })}
    </div>
  )
}
