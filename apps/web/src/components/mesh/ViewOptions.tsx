import type { ReactNode } from 'react'
import { CalendarClock, ChevronDown, Eye, EyeOff, Spline, Star, type LucideIcon } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  formatMultiFilter,
  parseMultiFilter,
  type MeshEventFilter,
  type MeshMode,
  type MeshSearch,
  type TagItem,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
import { ColorDot } from './FilterChip'

export type MeshView = Pick<MeshSearch, 'mode' | 'events' | 'depTag' | 'display'>

const MODES: ReadonlyArray<{ readonly value: MeshMode; readonly label: string }> = [
  { value: 'all', label: 'All nodes' },
  { value: 'monitored', label: 'My slice' },
  { value: 'only_mine', label: 'Only mine' },
  { value: 'impacted', label: 'Impacted' },
]
const EVENTS: ReadonlyArray<{ readonly value: MeshEventFilter; readonly label: string }> = [
  { value: 'all', label: 'All events' },
  { value: 'active', label: 'Outages' },
  { value: 'planned', label: 'Planned' },
]

const buttonClass = (changed: boolean) =>
  cn(
    'inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] font-medium transition-colors',
    changed
      ? 'bg-primary text-primary-foreground'
      : 'text-muted-foreground hover:bg-accent hover:text-foreground',
  )

/** The button names the current choice; on a phone only the icon fits. */
function ViewMenu({
  title,
  icon: Icon,
  label,
  changed,
  children,
}: {
  readonly title: string
  readonly icon: LucideIcon
  readonly label: string
  readonly changed: boolean
  readonly children: ReactNode
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={`${title}: ${label}`}
          className={buttonClass(changed)}
        >
          <Icon className="h-3 w-3 shrink-0" />
          <span className="hidden min-w-0 truncate side:inline">{label}</span>
          <ChevronDown className="ml-auto hidden h-3 w-3 shrink-0 opacity-60 side:inline" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** What the map shows, as one compact group in its toolbar. */
export function ViewOptions({
  view,
  depTags,
  onChange,
}: {
  readonly view: MeshView
  readonly depTags: ReadonlyArray<TagItem>
  readonly onChange: (patch: Partial<MeshView>) => void
}) {
  const links = parseMultiFilter(view.depTag)
  const hidesOthers = view.display === 'hide'
  const linkLabel =
    links.length === 0
      ? 'All links'
      : links.length === 1
        ? (depTags.find((t) => t.slug === links[0])?.name ?? links[0]!)
        : `${links.length} link tags`

  return (
    <>
      <ViewMenu
        title="Nodes"
        icon={Star}
        label={MODES.find((m) => m.value === view.mode)!.label}
        changed={view.mode !== 'all'}
      >
        <DropdownMenuRadioGroup
          value={view.mode}
          onValueChange={(v) => onChange({ mode: v as MeshMode })}
        >
          {MODES.map((m) => (
            <DropdownMenuRadioItem key={m.value} value={m.value}>
              {m.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </ViewMenu>

      <ViewMenu
        title="Events"
        icon={CalendarClock}
        label={EVENTS.find((e) => e.value === view.events)!.label}
        changed={view.events !== 'all'}
      >
        <DropdownMenuRadioGroup
          value={view.events}
          onValueChange={(v) => onChange({ events: v as MeshEventFilter })}
        >
          {EVENTS.map((e) => (
            <DropdownMenuRadioItem key={e.value} value={e.value}>
              {e.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </ViewMenu>

      {depTags.length > 0 && (
        <ViewMenu title="Links" icon={Spline} label={linkLabel} changed={links.length > 0}>
          {depTags.map((t) => (
            <DropdownMenuCheckboxItem
              key={t.id}
              checked={links.includes(t.slug)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(checked) =>
                onChange({
                  depTag: formatMultiFilter(
                    checked ? [...links, t.slug] : links.filter((l) => l !== t.slug),
                  ),
                })
              }
            >
              {t.color && <ColorDot color={t.color} />}
              {t.name}
            </DropdownMenuCheckboxItem>
          ))}
          {links.length > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => onChange({ depTag: 'all' })}>
                All links
              </DropdownMenuItem>
            </>
          )}
        </ViewMenu>
      )}

      <button
        type="button"
        aria-pressed={!hidesOthers}
        aria-label="Keep filtered-out nodes visible, dimmed"
        title={
          hidesOthers
            ? 'Filtered-out nodes are hidden. Click to dim them instead.'
            : 'Filtered-out nodes are dimmed. Click to hide them.'
        }
        onClick={() => onChange({ display: hidesOthers ? 'dim' : 'hide' })}
        className={buttonClass(!hidesOthers)}
      >
        {hidesOthers ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
        <span className="hidden side:inline">{hidesOthers ? 'Hide rest' : 'Dim rest'}</span>
      </button>
    </>
  )
}
