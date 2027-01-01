import { CalendarRange } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { HISTORY_RANGE_PRESETS, type HistoryRangePreset } from '@/domain/history-timeline'
import { cn } from '@/lib/utils'

const PRESET_CLASS =
  'shrink-0 rounded-md px-2.5 py-2 text-[11px] font-medium whitespace-nowrap transition-colors md:px-2 md:py-1'

/** Period presets and a custom range. `from` and `to` are local times of a datetime input. */
export function HistoryRangePicker({
  preset,
  from,
  to,
  onPresetChange,
  onFromChange,
  onToChange,
}: {
  readonly preset: HistoryRangePreset
  readonly from: string
  readonly to: string
  readonly onPresetChange: (preset: Exclude<HistoryRangePreset, 'custom'>) => void
  readonly onFromChange: (value: string) => void
  readonly onToChange: (value: string) => void
}) {
  const ends = [
    { label: 'From', value: from, onChange: onFromChange },
    { label: 'To', value: to, onChange: onToChange },
  ]
  return (
    <div className="@container space-y-2 rounded-lg border bg-muted/25 p-2.5">
      <div className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] md:flex-wrap">
        <CalendarRange className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        {HISTORY_RANGE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            title={p.title}
            aria-pressed={preset === p.id}
            onClick={() => onPresetChange(p.id)}
            className={cn(
              PRESET_CLASS,
              preset === p.id
                ? 'bg-primary text-primary-foreground shadow-2xs'
                : 'bg-background/80 text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            {p.label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={preset === 'custom'}
          onClick={() => onFromChange(from)}
          className={cn(
            PRESET_CLASS,
            preset === 'custom'
              ? 'bg-primary text-primary-foreground shadow-2xs'
              : 'bg-background/80 text-muted-foreground hover:bg-accent hover:text-foreground md:hidden',
          )}
        >
          Custom
        </button>
      </div>

      <div
        className={cn(
          'max-w-lg grid-cols-1 gap-2 md:grid @sm:grid-cols-2',
          // A phone has no room to spare for dates nobody asked about.
          preset === 'custom' ? 'grid' : 'hidden',
        )}
      >
        {ends.map((end) => (
          <label
            key={end.label}
            className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
          >
            <span className="w-8 shrink-0 font-medium">{end.label}</span>
            <Input
              type="datetime-local"
              aria-label={`History ${end.label.toLowerCase()} date`}
              value={end.value}
              onChange={(e) => end.onChange(e.target.value)}
              className="h-9 min-w-0 flex-1 bg-background px-2 text-[11px] md:h-7"
            />
          </label>
        ))}
      </div>

      {preset === 'custom' && from !== '' && to !== '' && to <= from && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">
          End date is before start date — swapped automatically.
        </p>
      )}
    </div>
  )
}
