import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Link,
  createFileRoute,
  stripSearchParams,
  useRouter,
} from '@tanstack/react-router'
import { ArrowRight, Link2, Plus, RotateCcw, Search, Star, Waypoints } from 'lucide-react'
import { MultiSelectFilter } from '@/components/MultiSelectFilter'
import { PropertyEditor } from '@/components/mesh/PropertyEditor'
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { mergeCustomFields } from '@/domain/field-groups'
import {
  COMPONENTS_SEARCH_DEFAULTS,
  DEPENDENCY_TYPE_META,
  componentsSearchValidator,
  parseMultiFilter,
  isOnGraph,
  type ComponentsSearch,
  type ComponentsStatusFilter,
  type CustomFieldsMap,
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
import { canCreateComponent, canManageTags } from '@/server/rbac'

export const Route = createFileRoute('/components')({
  validateSearch: componentsSearchValidator,
  search: {
    middlewares: [stripSearchParams(COMPONENTS_SEARCH_DEFAULTS)],
  },
  loaderDeps: ({ search }) => ({ graph: search.graph }),
  loader: async ({ deps }) => {
    const [snapshot, session] = await Promise.all([
      getMeshSnapshotFn({ data: { graph: deps.graph } }),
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
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const router = useRouter()
  const canCreate = canCreateComponent(session.user)
  const canManageFieldDefs = canManageTags(session.user)

  const [queryDraft, setQueryDraft] = useState(search.q)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setQueryDraft(search.q)
  }, [search.q])

  function updateSearch(patch: Partial<ComponentsSearch>, replace = false) {
    void navigate({
      search: (prev) => ({ ...prev, ...patch }),
      replace,
    })
  }

  function handleQueryChange(next: string) {
    setQueryDraft(next)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      updateSearch({ q: next }, true)
    }, 200)
  }

  function resetFilters() {
    updateSearch({
      q: '',
      team: 'all',
      nodeTag: 'all',
      status: 'all',
    })
  }

  const allNodeTags = useMemo(
    () => snapshot.tags.filter((t) => t.scope === 'node'),
    [snapshot.tags],
  )
  const nodeTags = useMemo(
    () => allNodeTags.filter((t) => t.computedRule === null),
    [allNodeTags],
  )
  const depTags = useMemo(
    () =>
      snapshot.tags.filter(
        (t) => t.scope === 'dependency' && t.computedRule === null,
      ),
    [snapshot.tags],
  )
  const tagById = useMemo(
    () => new Map(snapshot.tags.map((t) => [t.id, t])),
    [snapshot.tags],
  )
  const teams = useMemo(
    () =>
      Array.from(new Set(snapshot.mesh.components.map((c) => c.team))).sort((a, b) =>
        a.localeCompare(b),
      ),
    [snapshot.mesh.components],
  )

  const selectedTeamSet = useMemo(
    () => new Set(parseMultiFilter(search.team)),
    [search.team],
  )

  const selectedNodeTagIdSet = useMemo(() => {
    const slugs = new Set(parseMultiFilter(search.nodeTag))
    if (slugs.size === 0) return new Set<string>()
    return new Set(
      allNodeTags.filter((t) => slugs.has(t.slug)).map((t) => t.id),
    )
  }, [allNodeTags, search.nodeTag])

  const teamOptions = useMemo(
    () => teams.map((t) => ({ value: t, label: t })),
    [teams],
  )

  const nodeTagOptions = useMemo(
    () =>
      allNodeTags.map((tag) => ({
        value: tag.slug,
        label: tag.name,
        color: tag.color,
      })),
    [allNodeTags],
  )

  const filteredComponents = useMemo(() => {
    const q = search.q.trim().toLowerCase()
    return snapshot.mesh.components
      .filter((comp) => {
        if (selectedTeamSet.size > 0 && !selectedTeamSet.has(comp.team)) {
          return false
        }

        const activeSchedTagIds =
          snapshot.tagScheduleEval.activeTagIdsByComponent[comp.id] ?? []
        const computedTagIds =
          snapshot.computedTags.nodeTagIdsByComponent[comp.id] ?? []
        const effectiveTagIds = [
          ...comp.tagIds,
          ...activeSchedTagIds,
          ...computedTagIds,
        ]

        if (
          selectedNodeTagIdSet.size > 0 &&
          !effectiveTagIds.some((id) => selectedNodeTagIdSet.has(id))
        ) {
          return false
        }

        const impact = snapshot.propagation.components[comp.id]
        const hasAlertComputedField = Object.values(
          snapshot.computedFields[comp.id] ?? {},
        ).some((t) => t.isAlert)
        const hasAlertComputedTag = (
          snapshot.computedTags.nodeTracesByComponent[comp.id] ?? []
        ).some((t) => t.isAlert)
        const isImpacted =
          Boolean(impact?.hasActiveOutageImpact) ||
          Boolean(impact?.hasPlannedDowntimeImpact) ||
          activeSchedTagIds.length > 0 ||
          hasAlertComputedField ||
          hasAlertComputedTag

        if (search.status === 'impacted' && !isImpacted) return false
        if (search.status === 'watched' && !impact?.isMonitored) return false

        if (q) {
          const fieldText = Object.entries(comp.customFields)
            .map(([k, v]) => `${k} ${String(v)}`)
            .join(' ')
            .toLowerCase()
          const matchesText =
            comp.name.toLowerCase().includes(q) ||
            comp.slug.toLowerCase().includes(q) ||
            comp.team.toLowerCase().includes(q) ||
            comp.description.toLowerCase().includes(q) ||
            fieldText.includes(q)
          if (!matchesText) return false
        }
        return true
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [snapshot, search, selectedTeamSet, selectedNodeTagIdSet])

  const hasActiveFilters =
    search.q.trim() !== '' ||
    selectedTeamSet.size > 0 ||
    selectedNodeTagIdSet.size > 0 ||
    search.status !== 'all'

  const segmentedItemClass =
    'px-2.5 text-xs font-medium data-[state=on]:bg-primary data-[state=on]:text-primary-foreground'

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
  const [sourceId, setSourceId] = useState(snapshot.mesh.components[0]?.id ?? '')
  const [targetId, setTargetId] = useState(snapshot.mesh.components[1]?.id ?? '')
  const [depType, setDepType] = useState<DependencyType>('degraded')
  const [depTagIds, setDepTagIds] = useState<Array<string>>(
    depTags[0] ? [depTags[0].id] : [],
  )
  const [impactDescription, setImpactDescription] = useState('')
  const [depCustomFields, setDepCustomFields] = useState<CustomFieldsMap>({})
  const [depPropsEditing, setDepPropsEditing] = useState(false)

  function closeDepDialog() {
    setDepDialogOpen(false)
    setDepCustomFields({})
    setDepPropsEditing(false)
  }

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
          graphId: snapshot.graph.id,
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
    if (depPropsEditing) return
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
          customFields: depCustomFields,
        },
      })
      setImpactDescription('')
      closeDepDialog()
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
            {hasActiveFilters
              ? `Showing ${filteredComponents.length} of ${snapshot.mesh.components.length} components`
              : `${snapshot.mesh.components.length} components`}{' '}
            · {snapshot.mesh.dependencies.length} dependencies
          </p>
        </div>

        {canCreate && (
          <div className="flex flex-wrap items-center gap-2">
            <Dialog
              open={depDialogOpen}
              onOpenChange={(open) => {
                if (open) setDepDialogOpen(true)
                else closeDepDialog()
              }}
            >
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 gap-1.5">
                  <Link2 className="h-4 w-4" />
                  Add Dependency
                </Button>
              </DialogTrigger>
              <DialogContent className="max-h-[90dvh] overflow-y-auto">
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
                        {snapshot.mesh.components.map((c) => (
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
                        {snapshot.mesh.components.map((c) => (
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
                  <div className="border-t pt-3">
                    <PropertyEditor
                      scope="dependency"
                      values={depCustomFields}
                      fieldDefs={snapshot.customFields}
                      canEdit
                      canManageDefs={canManageFieldDefs}
                      nestedInForm
                      onEditingChange={setDepPropsEditing}
                      onSavePatch={async (patch) => {
                        setDepCustomFields((prev) =>
                          mergeCustomFields(prev, patch),
                        )
                      }}
                      onDefsChanged={async () => {
                        await router.invalidate()
                      }}
                    />
                  </div>
                  {depPropsEditing && (
                    <p className="text-right text-[11px] text-muted-foreground">
                      Finish or cancel the property form before linking.
                    </p>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={closeDepDialog}
                    >
                      Cancel
                    </Button>
                    <Button type="submit" disabled={busy || depPropsEditing}>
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

      {/* Filter bar */}
      <div className="flex flex-col gap-2.5 rounded-lg border bg-card/60 p-3 md:flex-row md:flex-wrap md:items-center">
        <div className="relative flex-1 md:max-w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={queryDraft}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="Search name, team, fields..."
            className="h-9 pl-8"
            aria-label="Search components"
          />
        </div>

        <MultiSelectFilter
          options={teamOptions}
          value={search.team}
          onChange={(value) => updateSearch({ team: value })}
          allLabel="All teams"
          pluralNoun="teams"
          ariaLabel="Filter by teams"
          className="h-9 w-full md:w-44"
        />

        <MultiSelectFilter
          options={nodeTagOptions}
          value={search.nodeTag}
          onChange={(value) => updateSearch({ nodeTag: value })}
          allLabel="All node tags"
          pluralNoun="tags"
          ariaLabel="Filter by node tags"
          className="h-9 w-full md:w-44"
        />

        <ToggleGroup
          type="single"
          variant="outline"
          value={search.status}
          onValueChange={(v) => {
            if (v) updateSearch({ status: v as ComponentsStatusFilter })
          }}
          className="justify-start"
          aria-label="Status filter"
        >
          <ToggleGroupItem value="all" className={segmentedItemClass}>
            All
          </ToggleGroupItem>
          <ToggleGroupItem value="impacted" className={segmentedItemClass}>
            Impacted
          </ToggleGroupItem>
          <ToggleGroupItem value="watched" className={segmentedItemClass}>
            Watched
          </ToggleGroupItem>
        </ToggleGroup>

        {hasActiveFilters && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 gap-1.5 text-xs"
            onClick={resetFilters}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </Button>
        )}
      </div>

      {filteredComponents.length === 0 ? (
        <Card>
          <CardContent className="space-y-2 py-10 text-center text-sm text-muted-foreground">
            <p>No components match the current filters.</p>
            {hasActiveFilters && (
              <Button size="sm" variant="outline" onClick={resetFilters}>
                Reset filters
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {filteredComponents.map((comp) => {
          const impact = snapshot.propagation.components[comp.id]
          const sevStyle =
            SEVERITY_STYLES[impact?.effectiveSeverity ?? 'operational']
          const shownOn =
            [snapshot.graph, ...snapshot.graphs].find((g) => isOnGraph(comp, g.id)) ??
            snapshot.graph
          const upCount = snapshot.mesh.dependencies.filter(
            (d) => d.targetId === comp.id,
          ).length
          const downCount = snapshot.mesh.dependencies.filter(
            (d) => d.sourceId === comp.id,
          ).length
          const activeSchedTagIds =
            snapshot.tagScheduleEval.activeTagIdsByComponent[comp.id] ?? []
          const computedTagIds =
            snapshot.computedTags.nodeTagIdsByComponent[comp.id] ?? []
          const effectiveTagIds = Array.from(
            new Set([...comp.tagIds, ...activeSchedTagIds, ...computedTagIds]),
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
                  {(snapshot.graphs.length > 1 || comp.graphIds?.length === 0) && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                      <Waypoints className="h-3 w-3" aria-label="Graphs" />
                      {snapshot.graphs
                        .filter((g) => isOnGraph(comp, g.id))
                        .map((g) => g.name)
                        .join(', ') || 'no graph'}
                    </span>
                  )}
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
                    search={{
                      ...(shownOn.slug !== 'default' ? { graph: shownOn.slug } : {}),
                      selected: comp.slug,
                    }}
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
      )}
    </div>
  )
}
