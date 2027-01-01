import type { ReactNode } from 'react'
import type { FacetOption } from '@/domain/mesh-navigation'
import { cn } from '@/lib/utils'

export function ColorDot({ color }: { readonly color: string }) {
  return (
    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
  )
}

export function FilterChip({
  active,
  onClick,
  label,
  row = false,
  children,
}: {
  readonly active: boolean
  readonly onClick: () => void
  readonly label?: string
  /** In the side panel of a wide screen: a full-width row instead of a pill. */
  readonly row?: boolean
  readonly children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors md:h-7 md:px-2.5',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'text-foreground hover:bg-accent',
        row && 'side:w-full side:rounded-md side:px-2 side:text-left',
        row && !active && 'side:border-transparent',
      )}
    >
      {children}
    </button>
  )
}

export function FacetChip({
  option,
  onToggle,
  row,
}: {
  readonly option: FacetOption
  readonly onToggle: (option: FacetOption) => void
  readonly row?: boolean
}) {
  return (
    <FilterChip active={option.selected} onClick={() => onToggle(option)} row={row}>
      <ChipContent
        color={option.color}
        name={option.label}
        count={option.count}
        active={option.selected}
        row={row}
      />
    </FilterChip>
  )
}

export function ChipContent({
  color,
  name,
  count,
  active,
  row = false,
}: {
  readonly color: string | null | undefined
  readonly name: string
  readonly count: number
  readonly active: boolean
  readonly row?: boolean
}) {
  return (
    <>
      {color && <ColorDot color={color} />}
      <span className={cn(row && 'side:min-w-0 side:flex-1 side:truncate')} title={row ? name : undefined}>
        {name}
      </span>
      <span className={active ? 'opacity-70' : 'text-muted-foreground'}>{count}</span>
    </>
  )
}
