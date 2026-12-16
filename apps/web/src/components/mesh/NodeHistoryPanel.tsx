import { useEffect, useMemo, useState } from 'react'
import { History, RefreshCw } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { groupFieldsByPrefix, parseFieldKey } from '@/domain/field-groups'
import type {
  ComponentHistoryEntry,
  ComponentHistoryKind,
  TagItem,
} from '@/domain/schema'
import { getComponentHistoryFn } from '@/server/functions'

type HistoryFilter = 'all' | 'tags' | 'fields'

const KIND_LABELS: Record<ComponentHistoryKind, string> = {
  created: 'Created',
  tags: 'Tags',
  fields: 'Properties',
  probe: 'Probe',
  import: 'JSON Import',
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return iso
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (diffSec < 10) return 'just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDays = Math.round(diffHr / 24)
  return `${diffDays}d ago`
}

interface NodeHistoryPanelProps {
  readonly componentId: string
  readonly tags: ReadonlyArray<TagItem>
  readonly refreshToken: number
}

export function NodeHistoryPanel({
  componentId,
  tags,
  refreshToken,
}: NodeHistoryPanelProps) {
  const [entries, setEntries] = useState<ReadonlyArray<ComponentHistoryEntry>>(
    [],
  )
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<HistoryFilter>('all')
  const [manualReload, setManualReload] = useState(0)

  const tagBySlug = useMemo(
    () =>
      new Map(
        tags.filter((t) => t.scope === 'node').map((t) => [t.slug, t]),
      ),
    [tags],
  )

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    getComponentHistoryFn({ data: { componentId, limit: 150 } })
      .then((rows) => {
        if (!cancelled) setEntries(rows)
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'Failed to load node history.',
          )
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [componentId, refreshToken, manualReload])

  const tagEntriesCount = useMemo(
    () =>
      entries.filter(
        (e) => e.tagsAdded.length > 0 || e.tagsRemoved.length > 0,
      ).length,
    [entries],
  )
  const fieldEntriesCount = useMemo(
    () => entries.filter((e) => e.fieldChanges.length > 0).length,
    [entries],
  )

  const filtered = useMemo(() => {
    if (filter === 'tags') {
      return entries.filter(
        (e) => e.tagsAdded.length > 0 || e.tagsRemoved.length > 0,
      )
    }
    if (filter === 'fields') {
      return entries.filter((e) => e.fieldChanges.length > 0)
    }
    return entries
  }, [entries, filter])

  const segItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ToggleGroup
          type="single"
          variant="outline"
          value={filter}
          onValueChange={(v) => {
            if (v) setFilter(v as HistoryFilter)
          }}
          aria-label="Filter history"
        >
          <ToggleGroupItem value="all" className={segItemClass}>
            All ({entries.length})
          </ToggleGroupItem>
          <ToggleGroupItem value="tags" className={segItemClass}>
            Tags ({tagEntriesCount})
          </ToggleGroupItem>
          <ToggleGroupItem value="fields" className={segItemClass}>
            Properties ({fieldEntriesCount})
          </ToggleGroupItem>
        </ToggleGroup>

        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 text-xs"
          disabled={loading}
          onClick={() => setManualReload((n) => n + 1)}
        >
          <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          Refresh
        </Button>
      </div>

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {loading && entries.length === 0 ? (
        <div className="space-y-2.5">
          <Skeleton className="h-20 rounded-lg" />
          <Skeleton className="h-20 rounded-lg" />
          <Skeleton className="h-20 rounded-lg" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed py-8 text-center text-xs text-muted-foreground">
          <History className="h-5 w-5 opacity-60" />
          <p className="font-medium text-foreground">No history recorded yet</p>
          <p>
            Changes to tags, custom fields, and probe status updates will appear
            here automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((entry) => {
            const hasTagDiff =
              entry.tagsAdded.length > 0 || entry.tagsRemoved.length > 0
            const hasFieldDiff = entry.fieldChanges.length > 0
            const groupedFields = hasFieldDiff
              ? groupFieldsByPrefix(entry.fieldChanges)
              : []

            return (
              <div
                key={entry.id}
                className="space-y-2 rounded-lg border bg-card p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Badge variant="secondary" className="text-[10px]">
                      {KIND_LABELS[entry.kind]}
                    </Badge>
                    <span className="font-medium text-foreground">
                      {entry.actor}
                    </span>
                  </div>
                  <span
                    className="text-[11px] text-muted-foreground"
                    title={new Date(entry.createdAt).toLocaleString()}
                  >
                    {formatRelativeTime(entry.createdAt)} ·{' '}
                    {new Date(entry.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>

                {hasTagDiff && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {entry.tagsAdded.map((slug) => {
                      const tag = tagBySlug.get(slug)
                      return (
                        <span
                          key={`+${slug}`}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                        >
                          <span>+</span>
                          {tag?.color && (
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: tag.color }}
                            />
                          )}
                          {tag?.name ?? slug}
                        </span>
                      )
                    })}
                    {entry.tagsRemoved.map((slug) => {
                      const tag = tagBySlug.get(slug)
                      return (
                        <span
                          key={`-${slug}`}
                          className="inline-flex items-center gap-1 rounded border border-destructive/30 bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive line-through"
                        >
                          <span>−</span>
                          {tag?.name ?? slug}
                        </span>
                      )
                    })}
                  </div>
                )}

                {hasFieldDiff && (
                  <div className="space-y-1.5">
                    {groupedFields.map((grp) => (
                      <div
                        key={grp.title}
                        className="rounded-md bg-muted/40 px-2.5 py-1.5 space-y-1"
                      >
                        {(groupedFields.length > 1 || grp.group !== null) && (
                          <div className="font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                            {grp.title}
                          </div>
                        )}
                        {grp.items.map((ch) => {
                          const leaf = parseFieldKey(ch.key).leaf
                          return (
                            <div
                              key={ch.key}
                              className="flex flex-wrap items-baseline justify-between gap-2 font-mono text-[11px]"
                            >
                              <span
                                className="text-muted-foreground"
                                title={ch.key}
                              >
                                {leaf}
                              </span>
                              <span className="break-all text-right">
                                {ch.before === null ? (
                                  <span className="text-emerald-700 dark:text-emerald-300">
                                    + {String(ch.after)}
                                  </span>
                                ) : ch.after === null ? (
                                  <span className="text-destructive line-through">
                                    {String(ch.before)}
                                  </span>
                                ) : (
                                  <span>
                                    <span className="text-muted-foreground line-through">
                                      {String(ch.before)}
                                    </span>{' '}
                                    <span className="text-muted-foreground">
                                      →
                                    </span>{' '}
                                    <span className="font-medium text-foreground">
                                      {String(ch.after)}
                                    </span>
                                  </span>
                                )}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
