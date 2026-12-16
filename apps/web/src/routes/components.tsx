import { useState } from 'react'
import { Link, createFileRoute, useRouter } from '@tanstack/react-router'
import { ArrowRight, Link2, Plus, Star } from 'lucide-react'
import { SEVERITY_STYLES } from '@/components/mesh/status-styles'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DEPENDENCY_TYPE_META,
  type DependencyType,
  type TagItem,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
import {
  createComponentFn,
  createDependencyFn,
  getMeshSnapshotFn,
  getSessionInfoFn,
} from '@/server/functions'
import { canCreateComponent } from '@/server/rbac'

export const Route = createFileRoute('/components')({
  loader: async () => {
    const [snapshot, session] = await Promise.all([
      getMeshSnapshotFn(),
      getSessionInfoFn(),
    ])
    return { snapshot, session }
  },
  pendingComponent: ComponentsPending,
  component: ComponentsPage,
})

function ComponentsPending() {
  return (
    <div className="mx-auto w-full max-w-5xl space-y-3 p-4 md:p-6">
      <Skeleton className="h-9 w-52" />
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
        <Skeleton className="h-36 rounded-xl" />
      </div>
    </div>
  )
}

function TagMultiSelect({
  tags,
  selectedIds,
  onToggle,
}: {
  readonly tags: ReadonlyArray<TagItem>
  readonly selectedIds: ReadonlyArray<string>
  readonly onToggle: (id: string) => void
}) {
  if (tags.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        No tags defined yet. Add tags in Settings.
      </p>
    )
  }
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map((tag) => {
        const active = selectedIds.includes(tag.id)
        return (
          <button
            key={tag.id}
            type="button"
            onClick={() => onToggle(tag.id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors',
              active
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border bg-background text-muted-foreground hover:text-foreground',
            )}
          >
            {tag.color && (
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: tag.color }}
              />
            )}
            {tag.name}
          </button>
        )
      })}
    </div>
  )
}

function ComponentsPage() {
  const { snapshot, session } = Route.useLoaderData()
  const router = useRouter()
  const canCreate = canCreateComponent(session.user)

  const nodeTags = snapshot.tags.filter(
    (t) => t.scope === 'node' && t.computedRule === null,
  )
  const depTags = snapshot.tags.filter(
    (t) => t.scope === 'dependency' && t.computedRule === null,
  )
  const tagById = new Map(snapshot.tags.map((t) => [t.id, t]))

  const [compDialogOpen, setCompDialogOpen] = useState(false)
  const [depDialogOpen, setDepDialogOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // New component state
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [team, setTeam] = useState('')
  const [ownerGroup, setOwnerGroup] = useState('')
  const [description, setDescription] = useState('')
  const [compTagIds, setCompTagIds] = useState<Array<string>>([])

  // New dependency state
  const [sourceId, setSourceId] = useState(snapshot.components[0]?.id ?? '')
  const [targetId, setTargetId] = useState(snapshot.components[1]?.id ?? '')
  const [depType, setDepType] = useState<DependencyType>('degraded')
  const [depTagIds, setDepTagIds] = useState<Array<string>>(
    depTags[0] ? [depTags[0].id] : [],
  )
  const [impactDescription, setImpactDescription] = useState('')

  function toggleInList(list: Array<string>, id: string): Array<string> {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
  }

  async function handleAddComponent(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const normalizedSlug =
        slug.trim() ||
        name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '')
      await createComponentFn({
        data: {
          name,
          slug: normalizedSlug,
          team,
          ownerGroup: ownerGroup.trim() || null,
          description,
          tier: 1,
          tagIds: compTagIds,
          customFields: {},
        },
      })
      setName('')
      setSlug('')
      setTeam('')
      setOwnerGroup('')
      setDescription('')
      setCompTagIds([])
      setCompDialogOpen(false)
      await router.invalidate()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create component.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleAddDependency(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await createDependencyFn({
        data: {
          sourceId,
          targetId,
          type: depType,
          impactDescription,
          tagIds: depTagIds,
          customFields: {},
        },
      })
      setImpactDescription('')
      setDepDialogOpen(false)
      await router.invalidate()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create dependency.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">
            System Components
          </h1>
          <p className="text-sm text-muted-foreground">
            {snapshot.components.length} components ·{' '}
            {snapshot.dependencies.length} dependencies
          </p>
        </div>

        {canCreate && (
          <div className="flex flex-wrap items-center gap-2">
            <Dialog open={depDialogOpen} onOpenChange={setDepDialogOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-1.5">
                  <Link2 className="h-4 w-4" />
                  Add Dependency
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Link Dependency</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleAddDependency} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="dep-source">Upstream provider</Label>
                    <Select value={sourceId} onValueChange={setSourceId}>
                      <SelectTrigger id="dep-source">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {snapshot.components.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name} ({c.team})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="dep-target">Downstream consumer</Label>
                    <Select value={targetId} onValueChange={setTargetId}>
                      <SelectTrigger id="dep-target">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {snapshot.components.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name} ({c.team})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label>Dependency tags (multiple allowed)</Label>
                    <TagMultiSelect
                      tags={depTags}
                      selectedIds={depTagIds}
                      onToggle={(id) =>
                        setDepTagIds((prev) => toggleInList(prev, id))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="dep-type">Outage propagation</Label>
                    <Select
                      value={depType}
                      onValueChange={(v) => setDepType(v as DependencyType)}
                    >
                      <SelectTrigger id="dep-type">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(
                          Object.entries(DEPENDENCY_TYPE_META) as Array<
                            [
                              DependencyType,
                              { label: string; shortImpact: string },
                            ]
                          >
                        ).map(([key, meta]) => (
                          <SelectItem key={key} value={key}>
                            {meta.label} — {meta.shortImpact}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="dep-impact">
                      How does an outage affect it?
                    </Label>
                    <Input
                      id="dep-impact"
                      required
                      placeholder="e.g. Card freeze fails; account transfers still work."
                      value={impactDescription}
                      onChange={(e) => setImpactDescription(e.target.value)}
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setDepDialogOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={busy}>
                      Link Dependency
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>

            <Dialog open={compDialogOpen} onOpenChange={setCompDialogOpen}>
              <DialogTrigger asChild>
                <Button size="sm" className="h-9 gap-1.5">
                  <Plus className="h-4 w-4" />
                  Register Component
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Register System Component</DialogTitle>
                </DialogHeader>
                <form onSubmit={handleAddComponent} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-name">Name</Label>
                    <Input
                      id="comp-name"
                      required
                      placeholder="e.g. Notifications Hub"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-slug">Slug (optional)</Label>
                    <Input
                      id="comp-slug"
                      placeholder="notifications-hub"
                      value={slug}
                      onChange={(e) => setSlug(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-team">Owning team</Label>
                    <Input
                      id="comp-team"
                      required
                      placeholder="e.g. Platform Messaging"
                      value={team}
                      onChange={(e) => setTeam(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-group">
                      OIDC owner group (optional)
                    </Label>
                    <Input
                      id="comp-group"
                      placeholder="e.g. team-messaging"
                      value={ownerGroup}
                      onChange={(e) => setOwnerGroup(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Node tags</Label>
                    <TagMultiSelect
                      tags={nodeTags}
                      selectedIds={compTagIds}
                      onToggle={(id) =>
                        setCompTagIds((prev) => toggleInList(prev, id))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="comp-desc">Description</Label>
                    <Input
                      id="comp-desc"
                      placeholder="What does this component do?"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => setCompDialogOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={busy}>
                      Register
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {snapshot.components.map((comp) => {
          const impact = snapshot.propagation.components[comp.id]
          const sevStyle =
            SEVERITY_STYLES[impact?.effectiveSeverity ?? 'operational']
          const upCount = snapshot.dependencies.filter(
            (d) => d.targetId === comp.id,
          ).length
          const downCount = snapshot.dependencies.filter(
            (d) => d.sourceId === comp.id,
          ).length
          const computedTagIds =
            snapshot.computedTags.nodeTagIdsByComponent[comp.id] ?? []
          const effectiveTagIds = Array.from(
            new Set([...comp.tagIds, ...computedTagIds]),
          )
          const appliedNodeTags = effectiveTagIds
            .map((id) => tagById.get(id))
            .filter((t): t is TagItem => Boolean(t))

          return (
            <Card key={comp.id} className="flex flex-col justify-between">
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-medium"
                    style={{
                      color: sevStyle.colorVar,
                      backgroundColor: sevStyle.bgVar,
                    }}
                  >
                    <span
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: sevStyle.colorVar }}
                    />
                    {sevStyle.label}
                  </span>
                  {impact?.isMonitored && (
                    <Star
                      className="h-4 w-4 fill-current"
                      style={{ color: 'var(--status-monitored)' }}
                    />
                  )}
                </div>
                <CardTitle className="mt-1 text-base">{comp.name}</CardTitle>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="text-[11px]">
                    {comp.team}
                  </Badge>
                  {appliedNodeTags.map((tag) => (
                    <span
                      key={tag.id}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium"
                      style={{
                        color: tag.color ?? 'var(--foreground)',
                        backgroundColor: tag.color
                          ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                          : 'var(--muted)',
                      }}
                    >
                      {tag.color && (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{ backgroundColor: tag.color }}
                        />
                      )}
                      {tag.name}
                    </span>
                  ))}
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="line-clamp-2 text-xs text-muted-foreground">
                  {comp.description}
                </p>
                <div className="flex items-center justify-between border-t pt-2.5 text-xs text-muted-foreground">
                  <span>
                    {upCount} upstream · {downCount} downstream
                  </span>
                  <Link
                    to="/"
                    search={{ selected: comp.slug }}
                    className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
                  >
                    Inspect
                    <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                </div>
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
