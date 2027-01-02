import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Plus, Trash2, Waypoints, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { isOnGraph, type ComponentItem, type GraphItem } from '@/domain/schema'
import { addToGraphFn, deleteComponentFn, removeFromGraphFn } from '@/server/functions'

/** The graphs that show a component: adds it to others, takes it off, or deletes it. */
export function ComponentGraphs({
  component,
  graph,
  graphs,
  canChange,
  canDelete,
  onChanged,
  onDeleted,
}: {
  readonly component: ComponentItem
  readonly graph: GraphItem
  readonly graphs: ReadonlyArray<GraphItem>
  readonly canChange: boolean
  readonly canDelete: boolean
  readonly onChanged: () => Promise<void>
  readonly onDeleted: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shownIn = graphs.filter((g) => isOnGraph(component, g.id))
  const others = graphs.filter((g) => !shownIn.includes(g))

  async function run(change: () => Promise<unknown>) {
    setBusy(true)
    setError(null)
    try {
      await change()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change the graphs.')
    } finally {
      setBusy(false)
    }
  }

  function handleDelete() {
    if (
      !window.confirm(
        `Delete "${component.name}" from every graph, with its dependencies, events and history?`,
      )
    ) {
      return
    }
    void run(async () => {
      await deleteComponentFn({ data: { id: component.id } })
      onDeleted()
    })
  }

  return (
    <section className="space-y-2 rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          <Waypoints className="h-3.5 w-3.5" />
          Graphs
        </h3>
        {canChange && others.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" disabled={busy}>
                <Plus className="h-3.5 w-3.5" />
                Add to graph
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {others.map((g) => (
                <DropdownMenuItem
                  key={g.id}
                  onSelect={() =>
                    void run(() =>
                      addToGraphFn({ data: { componentId: component.id, graphId: g.id } }),
                    )
                  }
                >
                  {g.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <ul className="space-y-1">
        {shownIn.map((g) => (
          <li key={g.id} className="flex min-h-7 items-center justify-between gap-2 text-sm">
            {g.id === graph.id ? (
              <span className="truncate font-medium">{g.name}</span>
            ) : (
              <Link
                to="/"
                search={{ graph: g.slug, selected: component.slug }}
                className="truncate underline-offset-2 hover:underline"
              >
                {g.name}
              </Link>
            )}
            {canChange && (
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                disabled={busy}
                onClick={() =>
                  void run(() =>
                    removeFromGraphFn({ data: { componentId: component.id, graphId: g.id } }),
                  )
                }
                aria-label={`Remove from ${g.name}`}
                title={`Remove from ${g.name}`}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {shownIn.length === 0
          ? 'On no graph. It is still checked and still alerts.'
          : shownIn.length > 1
            ? 'One component: same status, dependencies and alerts on every graph.'
            : null}
      </p>
      {canDelete && (
        <Button
          size="sm"
          variant="ghost"
          className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
          disabled={busy}
          onClick={handleDelete}
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete component
        </Button>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </section>
  )
}
