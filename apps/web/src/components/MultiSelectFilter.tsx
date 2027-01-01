import { useState } from 'react'
import { ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { formatMultiFilter, parseMultiFilter } from '@/domain/schema'
import { cn } from '@/lib/utils'

export { formatMultiFilter, parseMultiFilter }

export interface MultiSelectOption {
  readonly value: string
  readonly label: string
  readonly color?: string | null
}

interface MultiSelectFilterProps {
  readonly options: ReadonlyArray<MultiSelectOption>
  readonly value: string
  readonly onChange: (nextValue: string) => void
  readonly allLabel: string
  readonly pluralNoun: string
  readonly ariaLabel: string
  /** Adds a search box, for long lists. */
  readonly searchable?: boolean
  readonly className?: string
}

export function MultiSelectFilter({
  options,
  value,
  onChange,
  allLabel,
  pluralNoun,
  ariaLabel,
  searchable = false,
  className,
}: MultiSelectFilterProps) {
  const [query, setQuery] = useState('')
  const selected = parseMultiFilter(value)
  const selectedSet = new Set(selected)
  const selectedOptions = options.filter((o) => selectedSet.has(o.value))

  const needle = query.trim().toLowerCase()
  const visibleOptions = options.filter((o) => o.label.toLowerCase().includes(needle))

  function toggleValue(val: string) {
    const next = selectedSet.has(val)
      ? selected.filter((v) => v !== val)
      : [...selected, val]
    onChange(formatMultiFilter(next))
  }

  return (
    <DropdownMenu onOpenChange={() => setQuery('')}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={ariaLabel}
          className={cn(
            'h-10 justify-between gap-2 px-3 text-xs font-normal md:h-9',
            selectedOptions.length > 0 && 'border-primary/50 bg-primary/5',
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            {selectedOptions.length === 0 ? (
              <span className="text-muted-foreground">{allLabel}</span>
            ) : selectedOptions.length === 1 ? (
              <>
                {selectedOptions[0]!.color && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: selectedOptions[0]!.color }}
                  />
                )}
                <span className="truncate font-medium text-foreground">
                  {selectedOptions[0]!.label}
                </span>
              </>
            ) : (
              <>
                {selectedOptions.some((o) => o.color) && (
                  <span className="flex shrink-0 items-center -space-x-1">
                    {selectedOptions
                      .filter((o) => o.color)
                      .slice(0, 3)
                      .map((o) => (
                        <span
                          key={o.value}
                          className="h-2 w-2 rounded-full ring-1 ring-background"
                          style={{ backgroundColor: o.color! }}
                        />
                      ))}
                  </span>
                )}
                <span className="truncate font-medium text-foreground">
                  {selectedOptions.length} {pluralNoun}
                </span>
              </>
            )}
          </span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className={cn('max-h-72 overflow-y-auto', searchable ? 'w-72' : 'w-56')}>
        <div className="flex items-center justify-between px-2 py-1">
          <DropdownMenuLabel className="p-0 text-[11px] font-medium text-muted-foreground">
            Match any (OR)
          </DropdownMenuLabel>
          {selectedOptions.length > 0 && (
            <button
              type="button"
              onClick={() => onChange('all')}
              className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <X className="h-3 w-3" />
              Clear
            </button>
          )}
        </div>
        <DropdownMenuSeparator />
        {searchable && (
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // The menu would take the letters for its own search by first letter.
            onKeyDown={(e) => {
              if (e.key !== 'Escape' && e.key !== 'ArrowDown' && e.key !== 'Tab') e.stopPropagation()
            }}
            placeholder="Search..."
            aria-label={`Search: ${ariaLabel}`}
            autoComplete="off"
            className="mb-1 h-9 text-xs md:h-8"
          />
        )}
        {options.length === 0 ? (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            No options available
          </div>
        ) : (
          visibleOptions.map((opt) => (
            <DropdownMenuCheckboxItem
              key={opt.value}
              checked={selectedSet.has(opt.value)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={() => toggleValue(opt.value)}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                {opt.color && (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: opt.color }}
                  />
                )}
                <span className="truncate">{opt.label}</span>
              </span>
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
