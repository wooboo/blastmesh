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
  children,
}: {
  readonly active: boolean
  readonly onClick: () => void
  readonly label?: string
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
      )}
    >
      {children}
    </button>
  )
}

export function FacetChip({
  option,
  onToggle,
}: {
  readonly option: FacetOption
  readonly onToggle: (option: FacetOption) => void
}) {
  return (
    <FilterChip active={option.selected} onClick={() => onToggle(option)}>
      {option.color && <ColorDot color={option.color} />}
      {option.label}
      <span className={option.selected ? 'opacity-70' : 'text-muted-foreground'}>
        {option.count}
      </span>
    </FilterChip>
  )
}
