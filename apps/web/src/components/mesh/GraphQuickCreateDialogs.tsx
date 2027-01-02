import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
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
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { mergeCustomFields } from '@/domain/field-groups'
import {
  DEPENDENCY_TYPE_META,
  type ComponentItem,
  type CustomFieldDef,
  type CustomFieldsMap,
  type DependencyItem,
  type DependencyType,
  isOnGraph,
  type GraphItem,
  type TagItem,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
import {
  addToGraphFn,
  createComponentFn,
  createDependencyFn,
  saveComponentPositionsFn,
} from '@/server/functions'
import type { Mesh } from '@/server/service'
import type { LayoutPosition, NeighborSide } from './layout'
import { PropertyEditor } from './PropertyEditor'

export interface QuickAddNodeRequest {
  readonly anchorComponent: ComponentItem | null
  readonly side: NeighborSide | null
  readonly position: LayoutPosition
}

export interface QuickConnectRequest {
  readonly source: ComponentItem
  readonly target: ComponentItem
}

function slugifyName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
}

function TagPillPicker({
  tags,
  selectedIds,
  onToggle,
}: {
  readonly tags: ReadonlyArray<TagItem>
  readonly selectedIds: ReadonlyArray<string>
  readonly onToggle: (id: string) => void
}) {
  if (tags.length === 0) return null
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
              'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors',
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

/** Picks a component that the graph does not have yet. */
function ExistingComponentPicker({
  components,
  graphs,
  selectedId,
  onSelect,
}: {
  readonly components: ReadonlyArray<ComponentItem>
  readonly graphs: ReadonlyArray<GraphItem>
  readonly selectedId: string | null
  readonly onSelect: (component: ComponentItem) => void
}) {
  const [query, setQuery] = useState('')
  const wanted = query.trim().toLowerCase()
  const graphsOf = (c: ComponentItem) =>
    graphs
      .filter((g) => isOnGraph(c, g.id))
      .map((g) => g.name)
      .join(', ') || 'no graph'
  const matching = components.filter((c) =>
    [c.name, c.slug, c.team, graphsOf(c)].some((text) => text.toLowerCase().includes(wanted)),
  )
  return (
    <div className="space-y-1.5">
      <Input
        autoFocus
        type="search"
        aria-label="Search existing components"
        placeholder="Search by name, team or graph"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="h-9"
      />
      <ul className="max-h-52 divide-y overflow-y-auto rounded-md border">
        {matching.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              aria-pressed={c.id === selectedId}
              onClick={() => onSelect(c)}
              className={cn(
                'flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left text-sm hover:bg-accent',
                c.id === selectedId && 'bg-primary/10 font-medium',
              )}
            >
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{graphsOf(c)}</span>
            </button>
          </li>
        ))}
        {matching.length === 0 && (
          <li className="px-2.5 py-2 text-xs text-muted-foreground">No matching component.</li>
        )}
      </ul>
      <p className="text-xs text-muted-foreground">
        It comes with its dependencies on the components that are already here.
      </p>
    </div>
  )
}

export function QuickAddNodeDialog({
  request,
  graphId,
  mesh,
  graphs,
  existingTeams,
  manualNodeTags,
  manualDepTags,
  customFields,
  canManageFieldDefs,
  onFieldDefsChanged,
  onClose,
  onCreated,
}: {
  readonly request: QuickAddNodeRequest | null
  readonly graphId: string
  readonly mesh: Mesh
  readonly graphs: ReadonlyArray<GraphItem>
  readonly existingTeams: ReadonlyArray<string>
  readonly manualNodeTags: ReadonlyArray<TagItem>
  readonly manualDepTags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly canManageFieldDefs: boolean
  readonly onFieldDefsChanged?: () => Promise<void>
  readonly onClose: () => void
  readonly onCreated: (created: {
    readonly componentId: string
    readonly position: LayoutPosition
  }) => Promise<void>
}) {
  const [fromExisting, setFromExisting] = useState(false)
  const [existing, setExisting] = useState<ComponentItem | null>(null)
  const [name, setName] = useState('')
  const [team, setTeam] = useState('')
  const [description, setDescription] = useState('')
  const [nodeTagIds, setNodeTagIds] = useState<Array<string>>([])
  const [side, setSide] = useState<NeighborSide>('downstream')
  const [depType, setDepType] = useState<DependencyType>('degraded')
  const [depTagIds, setDepTagIds] = useState<Array<string>>([])
  const [impactDescription, setImpactDescription] = useState('')
  const [depCustomFields, setDepCustomFields] = useState<CustomFieldsMap>({})
  const [propsEditing, setPropsEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const defaultsRef = useRef({ existingTeams, manualDepTags })
  defaultsRef.current = { existingTeams, manualDepTags }

  useEffect(() => {
    if (!request) return
    const { existingTeams: teams, manualDepTags: depTags } = defaultsRef.current
    setFromExisting(false)
    setExisting(null)
    setName('')
    setTeam(request.anchorComponent?.team ?? teams[0] ?? 'Platform')
    setDescription('')
    setNodeTagIds([])
    setSide(request.side ?? 'downstream')
    setDepType('degraded')
    setDepTagIds(depTags[0] ? [depTags[0].id] : [])
    setImpactDescription('')
    setDepCustomFields({})
    setPropsEditing(false)
    setError(null)
  }, [request])

  const available = mesh.components.filter((c) => !isOnGraph(c, graphId))

  const previewSlug = useMemo(() => slugifyName(name), [name])

  function toggleIn(list: Array<string>, id: string) {
    return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
  }

  async function addComponent(): Promise<{ readonly id: string }> {
    if (existing) {
      await addToGraphFn({ data: { componentId: existing.id, graphId } })
      return existing
    }
    const trimmedName = name.trim()
    return createComponentFn({
      data: {
        graphId,
        name: trimmedName,
        slug: slugifyName(trimmedName) || `node-${Date.now().toString(36)}`,
        team: team.trim(),
        ownerGroup: null,
        description: description.trim(),
        tier: 1,
        tagIds: nodeTagIds,
        customFields: {},
      },
    })
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!request || propsEditing) return
    if (fromExisting ? !existing : !name.trim() || !team.trim()) {
      setError(fromExisting ? 'Choose a component.' : 'Name and team are required.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await addComponent()

      const pos = {
        x: Math.round(request.position.x),
        y: Math.round(request.position.y),
      }
      await saveComponentPositionsFn({
        data: {
          graphId,
          positions: [{ componentId: created.id, x: pos.x, y: pos.y }],
        },
      })

      if (request.anchorComponent) {
        const sourceId =
          side === 'upstream' ? created.id : request.anchorComponent.id
        const targetId =
          side === 'upstream' ? request.anchorComponent.id : created.id
        if (linked.length === 0) {
          await createDependencyFn({
            data: {
              sourceId,
              targetId,
              type: depType,
              impactDescription: impactDescription.trim(),
              tagIds: depTagIds,
              customFields: depCustomFields,
            },
          })
        }
      }

      onClose()
      await onCreated({ componentId: created.id, position: pos })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create node.')
    } finally {
      setBusy(false)
    }
  }

  const anchor = request?.anchorComponent ?? null
  // Already between the two, from another graph. This graph will show them as they are.
  const linked =
    anchor && existing
      ? mesh.dependencies.filter((d) =>
          side === 'upstream'
            ? d.sourceId === existing.id && d.targetId === anchor.id
            : d.sourceId === anchor.id && d.targetId === existing.id,
        )
      : []
  const newName = (fromExisting ? existing?.name : name.trim()) || 'New node'
  const title = !anchor
    ? 'Add Node'
    : side === 'upstream'
      ? 'Add Upstream Node'
      : 'Add Downstream Node'

  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        {request && (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {anchor && (
              <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-2 text-xs">
                <div className="flex min-w-0 items-center gap-1.5 font-medium">
                  <span className="truncate rounded bg-background px-1.5 py-0.5 text-foreground shadow-2xs">
                    {side === 'upstream' ? newName : anchor.name}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="truncate rounded bg-background px-1.5 py-0.5 text-foreground shadow-2xs">
                    {side === 'upstream' ? anchor.name : newName}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-1.5 text-[11px]"
                  onClick={() =>
                    setSide((s) =>
                      s === 'upstream' ? 'downstream' : 'upstream',
                    )
                  }
                  title="Flip dependency direction"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  Flip
                </Button>
              </div>
            )}

            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                {error}
              </div>
            )}

            {available.length > 0 && (
              <ToggleGroup
                type="single"
                variant="outline"
                value={fromExisting ? 'existing' : 'new'}
                onValueChange={(v) => {
                  if (!v) return
                  setFromExisting(v === 'existing')
                  setExisting(null)
                  setError(null)
                }}
                className="grid w-full grid-cols-2"
                aria-label="Which node to add"
              >
                <ToggleGroupItem value="new" className="text-xs">
                  New node
                </ToggleGroupItem>
                <ToggleGroupItem value="existing" className="text-xs">
                  Existing node
                </ToggleGroupItem>
              </ToggleGroup>
            )}

            {fromExisting ? (
              <ExistingComponentPicker
                components={available}
                graphs={graphs}
                selectedId={existing?.id ?? null}
                onSelect={setExisting}
              />
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label htmlFor="quick-node-name" className="text-xs">
                      Name
                    </Label>
                    <Input
                      id="quick-node-name"
                      autoFocus
                      required
                      placeholder="e.g. Redis Cache"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="h-9"
                    />
                    {previewSlug && (
                      <p className="font-mono text-[10px] text-muted-foreground">
                        slug: {previewSlug}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="quick-node-team" className="text-xs">
                      Team
                    </Label>
                    <Input
                      id="quick-node-team"
                      list="blastmesh-existing-teams"
                      required
                      placeholder="e.g. Core Infra"
                      value={team}
                      onChange={(e) => setTeam(e.target.value)}
                      className="h-9"
                    />
                    <datalist id="blastmesh-existing-teams">
                      {existingTeams.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="quick-node-desc" className="text-xs">
                    Description (optional)
                  </Label>
                  <Input
                    id="quick-node-desc"
                    placeholder="What does this component do?"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="h-9"
                  />
                </div>

                {manualNodeTags.length > 0 && (
                  <div className="space-y-1">
                    <Label className="text-xs">Node tags</Label>
                    <TagPillPicker
                      tags={manualNodeTags}
                      selectedIds={nodeTagIds}
                      onToggle={(id) => setNodeTagIds((prev) => toggleIn(prev, id))}
                    />
                  </div>
                )}
              </>
            )}

            {linked.length > 0 && (
              <p className="border-t pt-3 text-xs text-muted-foreground">
                Already connected ({linked.map((d) => DEPENDENCY_TYPE_META[d.type].label).join(', ')}
                ). This graph will show it too.
              </p>
            )}

            {anchor && linked.length === 0 && (
              <div className="space-y-2.5 border-t pt-3">
                <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Edge connection
                </div>

                <div className="space-y-1">
                  <Label htmlFor="quick-add-dep-type" className="text-xs">
                    Outage propagation
                  </Label>
                  <Select
                    value={depType}
                    onValueChange={(v) => setDepType(v as DependencyType)}
                  >
                    <SelectTrigger id="quick-add-dep-type" className="h-9">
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

                {manualDepTags.length > 0 && (
                  <div className="space-y-1">
                    <Label className="text-xs">Dependency tags</Label>
                    <TagPillPicker
                      tags={manualDepTags}
                      selectedIds={depTagIds}
                      onToggle={(id) =>
                        setDepTagIds((prev) => toggleIn(prev, id))
                      }
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <Label htmlFor="quick-add-impact" className="text-xs">
                    Impact note (optional)
                  </Label>
                  <Input
                    id="quick-add-impact"
                    placeholder="e.g. Requests slow down or fail when upstream is down"
                    value={impactDescription}
                    onChange={(e) => setImpactDescription(e.target.value)}
                    className="h-9"
                  />
                </div>

                <div className="border-t pt-2.5">
                  <PropertyEditor
                    scope="dependency"
                    values={depCustomFields}
                    fieldDefs={customFields}
                    canEdit
                    canManageDefs={canManageFieldDefs}
                    nestedInForm
                    onEditingChange={setPropsEditing}
                    onSavePatch={async (patch) => {
                      setDepCustomFields((prev) =>
                        mergeCustomFields(prev, patch),
                      )
                    }}
                    onDefsChanged={onFieldDefsChanged}
                  />
                </div>
              </div>
            )}

            {propsEditing && (
              <p className="text-right text-[11px] text-muted-foreground">
                Finish or cancel the property form before creating.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy || propsEditing}>
                {fromExisting
                  ? anchor && linked.length === 0
                    ? 'Add & Connect'
                    : 'Add Node'
                  : anchor
                    ? 'Create & Connect'
                    : 'Create Node'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function QuickConnectEdgeDialog({
  request,
  existingDependencies,
  manualDepTags,
  customFields,
  canManageFieldDefs,
  onFieldDefsChanged,
  onClose,
  onCreated,
}: {
  readonly request: QuickConnectRequest | null
  readonly existingDependencies: ReadonlyArray<DependencyItem>
  readonly manualDepTags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  readonly canManageFieldDefs: boolean
  readonly onFieldDefsChanged?: () => Promise<void>
  readonly onClose: () => void
  readonly onCreated: () => Promise<void>
}) {
  const [swapped, setSwapped] = useState(false)
  const [depType, setDepType] = useState<DependencyType>('degraded')
  const [depTagIds, setDepTagIds] = useState<Array<string>>([])
  const [impactDescription, setImpactDescription] = useState('')
  const [depCustomFields, setDepCustomFields] = useState<CustomFieldsMap>({})
  const [propsEditing, setPropsEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const defaultDepTagsRef = useRef(manualDepTags)
  defaultDepTagsRef.current = manualDepTags

  useEffect(() => {
    if (!request) return
    const depTags = defaultDepTagsRef.current
    setSwapped(false)
    setDepType('degraded')
    setDepTagIds(depTags[0] ? [depTags[0].id] : [])
    setImpactDescription('')
    setDepCustomFields({})
    setPropsEditing(false)
    setError(null)
  }, [request])

  const source = request ? (swapped ? request.target : request.source) : null
  const target = request ? (swapped ? request.source : request.target) : null

  const existingCount = useMemo(() => {
    if (!source || !target) return 0
    return existingDependencies.filter(
      (d) => d.sourceId === source.id && d.targetId === target.id,
    ).length
  }, [existingDependencies, source, target])

  function toggleTag(id: string) {
    setDepTagIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!source || !target || propsEditing) return
    setBusy(true)
    setError(null)
    try {
      await createDependencyFn({
        data: {
          sourceId: source.id,
          targetId: target.id,
          type: depType,
          impactDescription: impactDescription.trim(),
          tagIds: depTagIds,
          customFields: depCustomFields,
        },
      })
      onClose()
      await onCreated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create dependency.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Connect Dependency</DialogTitle>
        </DialogHeader>

        {source && target && (
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-2.5 py-2 text-xs">
              <div className="flex min-w-0 items-center gap-1.5 font-medium">
                <span className="truncate rounded bg-background px-1.5 py-0.5 text-foreground shadow-2xs">
                  {source.name}
                </span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="truncate rounded bg-background px-1.5 py-0.5 text-foreground shadow-2xs">
                  {target.name}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 px-1.5 text-[11px]"
                onClick={() => setSwapped((s) => !s)}
                title="Swap upstream and downstream"
              >
                <ArrowLeftRight className="h-3 w-3" />
                Flip
              </Button>
            </div>

            {existingCount > 0 && (
              <p className="text-[11px] text-muted-foreground">
                {existingCount} dependenc{existingCount === 1 ? 'y' : 'ies'}{' '}
                already exist{existingCount === 1 ? 's' : ''} in this direction
                — adding another relation on the same link.
              </p>
            )}

            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                {error}
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="quick-edge-type" className="text-xs">
                Outage propagation
              </Label>
              <Select
                value={depType}
                onValueChange={(v) => setDepType(v as DependencyType)}
              >
                <SelectTrigger id="quick-edge-type" className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(
                    Object.entries(DEPENDENCY_TYPE_META) as Array<
                      [DependencyType, { label: string; shortImpact: string }]
                    >
                  ).map(([key, meta]) => (
                    <SelectItem key={key} value={key}>
                      {meta.label} — {meta.shortImpact}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {manualDepTags.length > 0 && (
              <div className="space-y-1">
                <Label className="text-xs">Dependency tags</Label>
                <TagPillPicker
                  tags={manualDepTags}
                  selectedIds={depTagIds}
                  onToggle={toggleTag}
                />
              </div>
            )}

            <div className="space-y-1">
              <Label htmlFor="quick-edge-impact" className="text-xs">
                Impact note (optional)
              </Label>
              <Input
                id="quick-edge-impact"
                autoFocus
                placeholder="e.g. If upstream is down, downstream degrades"
                value={impactDescription}
                onChange={(e) => setImpactDescription(e.target.value)}
                className="h-9"
              />
            </div>

            <div className="border-t pt-2.5">
              <PropertyEditor
                scope="dependency"
                values={depCustomFields}
                fieldDefs={customFields}
                canEdit
                canManageDefs={canManageFieldDefs}
                nestedInForm
                onEditingChange={setPropsEditing}
                onSavePatch={async (patch) => {
                  setDepCustomFields((prev) => mergeCustomFields(prev, patch))
                }}
                onDefsChanged={onFieldDefsChanged}
              />
            </div>

            {propsEditing && (
              <p className="text-right text-[11px] text-muted-foreground">
                Finish or cancel the property form before connecting.
              </p>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={busy || propsEditing}>
                Connect
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
