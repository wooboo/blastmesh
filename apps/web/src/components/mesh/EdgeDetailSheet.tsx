import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  ArrowLeftRight,
  ArrowRight,
  ExternalLink,
  ListChecks,
  Pencil,
  Plus,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { groupFieldsByPrefix, parseFieldKey } from '@/domain/field-groups'
import {
  DEPENDENCY_TYPE_META,
  isOnGraph,
  type ComponentItem,
  type CustomFieldDef,
  type CustomFieldValue,
  type DependencyItem,
  type DependencyType,
  type SessionUser,
  type TagItem,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
import {
  createDependencyFn,
  deleteDependencyFn,
  setDependencyCustomFieldsFn,
  setDependencyTagsFn,
  updateDependencyFn,
} from '@/server/functions'
import { canManageDependencies } from '@/server/rbac'
import type { MeshSnapshot } from '@/server/service'

interface EdgeDetailSheetProps {
  readonly source: ComponentItem | null
  readonly target: ComponentItem | null
  readonly snapshot: MeshSnapshot
  readonly user: SessionUser | null
  readonly onClose: () => void
  readonly onSelectComponent: (slug: string) => void
  readonly onSelectEdge: (edgeSlugKey: string) => void
  readonly onMutated: () => Promise<void>
}

export function EdgeDetailSheet({
  source,
  target,
  snapshot,
  user,
  onClose,
  onSelectComponent,
  onSelectEdge,
  onMutated,
}: EdgeDetailSheetProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [editingMetaId, setEditingMetaId] = useState<string | null>(null)
  const [editType, setEditType] = useState<DependencyType>('degraded')
  const [editImpact, setEditImpact] = useState('')

  const [editingFieldsId, setEditingFieldsId] = useState<string | null>(null)
  const [fieldDraft, setFieldDraft] = useState<Record<string, CustomFieldValue>>(
    {},
  )

  const [addingNew, setAddingNew] = useState(false)
  const [newType, setNewType] = useState<DependencyType>('degraded')
  const [newImpact, setNewImpact] = useState('')
  const [newTagIds, setNewTagIds] = useState<Array<string>>([])

  if (!source || !target) {
    return <Sheet open={false} onOpenChange={() => {}} />
  }

  const dependencies = snapshot.mesh.dependencies.filter(
    (d) => d.sourceId === source.id && d.targetId === target.id,
  )
  const reverseDeps = snapshot.mesh.dependencies.filter(
    (d) => d.sourceId === target.id && d.targetId === source.id,
  )
  const canEdit = canManageDependencies(user, source, target)
  const shownIn = snapshot.graphs.filter((g) => isOnGraph(source, g.id) && isOnGraph(target, g.id))

  const tagById = new Map(snapshot.tags.map((t) => [t.id, t]))
  const manualDepTags = snapshot.tags.filter(
    (t) => t.scope === 'dependency' && t.computedRule === null,
  )
  const depFieldDefs = snapshot.customFields.filter(
    (f) => f.scope === 'dependency',
  )

  async function handleToggleDepTag(dep: DependencyItem, tagId: string) {
    if (!canEdit) return
    const next = dep.tagIds.includes(tagId)
      ? dep.tagIds.filter((id) => id !== tagId)
      : [...dep.tagIds, tagId]
    setBusy(true)
    setError(null)
    try {
      await setDependencyTagsFn({
        data: { dependencyId: dep.id, tagIds: next },
      })
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update edge tags.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveMeta(e: React.FormEvent, depId: string) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await updateDependencyFn({
        data: {
          id: depId,
          type: editType,
          impactDescription: editImpact,
        },
      })
      setEditingMetaId(null)
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to update dependency.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveFields(e: React.FormEvent, depId: string) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await setDependencyCustomFieldsFn({
        data: { dependencyId: depId, customFields: fieldDraft },
      })
      setEditingFieldsId(null)
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save edge properties.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDeleteDep(depId: string) {
    if (
      shownIn.length > 1 &&
      !window.confirm(
        `Delete this dependency from every graph that shows it (${shownIn.map((g) => g.name).join(', ')})?`,
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await deleteDependencyFn({ data: { id: depId } })
      await onMutated()
      if (dependencies.length <= 1) {
        onClose()
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to delete dependency.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleCreateExtra(e: React.FormEvent) {
    e.preventDefault()
    if (!source || !target) return
    setBusy(true)
    setError(null)
    try {
      await createDependencyFn({
        data: {
          sourceId: source.id,
          targetId: target.id,
          type: newType,
          impactDescription: newImpact,
          tagIds: newTagIds,
          customFields: {},
        },
      })
      setNewImpact('')
      setNewTagIds([])
      setAddingNew(false)
      await onMutated()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to add dependency.',
      )
    } finally {
      setBusy(false)
    }
  }

  function renderFieldEditor(
    defs: ReadonlyArray<CustomFieldDef>,
    draft: Record<string, CustomFieldValue>,
  ) {
    const groups = groupFieldsByPrefix(defs)
    return (
      <div className="space-y-2.5">
        {groups.map((grp) => (
          <div
            key={grp.title}
            className="space-y-2 rounded-md border bg-muted/20 p-2.5"
          >
            {(groups.length > 1 || grp.group !== null) && (
              <div className="font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {grp.title}
              </div>
            )}
            {grp.items.map((field) => {
              const val = draft[field.key]
              if (field.fieldType === 'boolean') {
                return (
                  <div
                    key={field.id}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <Label>{field.label}</Label>
                    <Switch
                      checked={val === true}
                      onCheckedChange={(checked) =>
                        setFieldDraft((prev) => ({
                          ...prev,
                          [field.key]: checked,
                        }))
                      }
                    />
                  </div>
                )
              }
              if (field.fieldType === 'select') {
                return (
                  <div key={field.id} className="space-y-1">
                    <Label className="text-xs">{field.label}</Label>
                    <Select
                      value={typeof val === 'string' ? val : '__empty__'}
                      onValueChange={(v) =>
                        setFieldDraft((prev) => {
                          const next = { ...prev }
                          if (v === '__empty__') delete next[field.key]
                          else next[field.key] = v
                          return next
                        })
                      }
                    >
                      <SelectTrigger className="h-8 text-xs">
                        <SelectValue placeholder="Not set" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__empty__">Not set</SelectItem>
                        {field.options.map((opt) => (
                          <SelectItem key={opt} value={opt}>
                            {opt}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )
              }
              return (
                <div key={field.id} className="space-y-1">
                  <Label className="text-xs">
                    {field.label}
                    <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">
                      {parseFieldKey(field.key).leaf}
                    </span>
                  </Label>
                  <Input
                    type={
                      field.fieldType === 'number'
                        ? 'number'
                        : field.fieldType === 'url'
                          ? 'url'
                          : 'text'
                    }
                    className="h-8 text-xs"
                    value={
                      val === undefined || typeof val === 'boolean'
                        ? ''
                        : String(val)
                    }
                    onChange={(e) => {
                      const raw = e.target.value
                      setFieldDraft((prev) => {
                        const next = { ...prev }
                        if (!raw.trim()) {
                          delete next[field.key]
                        } else if (field.fieldType === 'number') {
                          const n = Number(raw)
                          if (!Number.isNaN(n)) next[field.key] = n
                        } else {
                          next[field.key] = raw
                        }
                        return next
                      })
                    }}
                  />
                </div>
              )
            })}
          </div>
        ))}
      </div>
    )
  }

  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader className="text-left">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge variant="outline">Edge Connection</Badge>
            <Badge variant="secondary">
              {dependencies.length} dependenc
              {dependencies.length === 1 ? 'y' : 'ies'}
            </Badge>
          </div>
          <SheetTitle className="mt-1 flex flex-wrap items-center gap-2 text-lg">
            <button
              type="button"
              onClick={() => onSelectComponent(source.slug)}
              className="rounded-md bg-muted px-2 py-0.5 text-left text-sm font-semibold hover:bg-accent"
            >
              {source.name}
            </button>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            <button
              type="button"
              onClick={() => onSelectComponent(target.slug)}
              className="rounded-md bg-muted px-2 py-0.5 text-left text-sm font-semibold hover:bg-accent"
            >
              {target.name}
            </button>
          </SheetTitle>
          <SheetDescription>
            Outages or delays on <strong>{source.name}</strong> propagate
            downstream to <strong>{target.name}</strong> along these links.
            {shownIn.length > 1 &&
              ` Shared by the graphs ${shownIn.map((g) => g.name).join(', ')}.`}
          </SheetDescription>

          {reverseDeps.length > 0 && (
            <div className="pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1.5 text-xs"
                onClick={() => onSelectEdge(`${target.slug}:${source.slug}`)}
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                Inspect reverse ({target.name} → {source.name})
              </Button>
            </div>
          )}
        </SheetHeader>

        <div className="mt-4 space-y-4 px-4 pb-6">
          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}

          {dependencies.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
              No dependencies left on this link.
            </div>
          ) : (
            dependencies.map((dep, idx) => {
              const isEditingMeta = editingMetaId === dep.id
              const isEditingFields = editingFieldsId === dep.id
              const computedTagIds =
                snapshot.computedTags.depTagIdsByDependency[dep.id] ?? []
              const computedTags = computedTagIds
                .map((id) => tagById.get(id))
                .filter((t): t is TagItem => Boolean(t))

              const defByKey = new Map(depFieldDefs.map((f) => [f.key, f]))
              const fieldEntries: Array<{
                key: string
                label: string
                fieldType: CustomFieldDef['fieldType']
                value: CustomFieldValue | undefined
              }> = depFieldDefs.map((f) => ({
                key: f.key,
                label: f.label,
                fieldType: f.fieldType,
                value: dep.customFields[f.key],
              }))
              for (const [k, v] of Object.entries(dep.customFields)) {
                if (!defByKey.has(k)) {
                  fieldEntries.push({
                    key: k,
                    label: parseFieldKey(k).leaf,
                    fieldType:
                      typeof v === 'string' && /^https?:\/\//i.test(v)
                        ? 'url'
                        : typeof v === 'boolean'
                          ? 'boolean'
                          : typeof v === 'number'
                            ? 'number'
                            : 'text',
                    value: v,
                  })
                }
              }
              const fieldGroups = groupFieldsByPrefix(fieldEntries)

              return (
                <div
                  key={dep.id}
                  className="space-y-3 rounded-lg border bg-card p-3.5"
                >
                  {/* Dependency header + propagation type */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {dependencies.length > 1 && (
                          <span className="font-mono text-[10px] text-muted-foreground">
                            #{idx + 1}
                          </span>
                        )}
                        <Badge variant="outline" className="text-xs">
                          {DEPENDENCY_TYPE_META[dep.type].label}
                        </Badge>
                        <span className="text-[11px] text-muted-foreground">
                          {DEPENDENCY_TYPE_META[dep.type].shortImpact}
                        </span>
                      </div>
                      {!isEditingMeta && (
                        <p className="text-sm text-foreground">
                          {dep.impactDescription || (
                            <span className="text-muted-foreground italic">
                              No impact description set.
                            </span>
                          )}
                        </p>
                      )}
                    </div>

                    {canEdit && (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label="Edit dependency details"
                          onClick={() => {
                            if (isEditingMeta) {
                              setEditingMetaId(null)
                            } else {
                              setEditType(dep.type)
                              setEditImpact(dep.impactDescription)
                              setEditingMetaId(dep.id)
                            }
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          aria-label="Delete dependency"
                          disabled={busy}
                          onClick={() => handleDeleteDep(dep.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Inline meta editor (type + impact description) */}
                  {isEditingMeta && (
                    <form
                      onSubmit={(e) => handleSaveMeta(e, dep.id)}
                      className="space-y-3 rounded-md border bg-muted/20 p-2.5"
                    >
                      <div className="space-y-1">
                        <Label className="text-xs">Outage propagation</Label>
                        <Select
                          value={editType}
                          onValueChange={(v) => setEditType(v as DependencyType)}
                        >
                          <SelectTrigger className="h-8 text-xs">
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
                      <div className="space-y-1">
                        <Label className="text-xs">Impact description</Label>
                        <Input
                          className="h-8 text-xs"
                          value={editImpact}
                          onChange={(e) => setEditImpact(e.target.value)}
                          placeholder="Describe what breaks when upstream is down..."
                        />
                      </div>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 text-xs"
                          onClick={() => setEditingMetaId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="submit"
                          size="sm"
                          className="h-7 text-xs"
                          disabled={busy}
                        >
                          Save
                        </Button>
                      </div>
                    </form>
                  )}

                  {/* Dependency Tags */}
                  <div className="space-y-1.5 border-t pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        <Tag className="h-3 w-3" />
                        Dependency Tags
                      </span>
                      <Link
                        to="/settings"
                        className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                      >
                        Manage styles
                      </Link>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {manualDepTags.map((tag) => {
                        const active = dep.tagIds.includes(tag.id)
                        if (!active && !canEdit) return null
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            disabled={busy || !canEdit}
                            onClick={() => handleToggleDepTag(dep, tag.id)}
                            className={cn(
                              'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-all',
                              active
                                ? 'opacity-100'
                                : 'border-dashed border-border bg-transparent text-muted-foreground opacity-60 hover:opacity-100',
                            )}
                            style={
                              active
                                ? {
                                    color: tag.color ?? 'var(--foreground)',
                                    borderColor: tag.color ?? 'var(--primary)',
                                    backgroundColor: tag.color
                                      ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                                      : 'var(--muted)',
                                  }
                                : undefined
                            }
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
                      {computedTags.map((tag) => (
                        <span
                          key={tag.id}
                          className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                          style={{
                            color: tag.color ?? 'var(--foreground)',
                            borderColor: tag.color ?? 'var(--border)',
                            backgroundColor: tag.color
                              ? `color-mix(in oklch, ${tag.color} 14%, transparent)`
                              : 'var(--muted)',
                          }}
                        >
                          <Sparkles className="h-2.5 w-2.5" />
                          {tag.name}
                        </span>
                      ))}
                      {!canEdit &&
                        dep.tagIds.length === 0 &&
                        computedTags.length === 0 && (
                          <span className="text-xs text-muted-foreground">
                            No tags assigned.
                          </span>
                        )}
                    </div>
                  </div>

                  {/* Dependency Custom Fields */}
                  {(depFieldDefs.length > 0 || fieldEntries.length > 0) && (
                    <div className="space-y-2 border-t pt-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                          <ListChecks className="h-3 w-3" />
                          Properties
                        </span>
                        {canEdit && depFieldDefs.length > 0 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            onClick={() => {
                              if (isEditingFields) {
                                setEditingFieldsId(null)
                              } else {
                                setFieldDraft({ ...dep.customFields })
                                setEditingFieldsId(dep.id)
                              }
                            }}
                          >
                            {isEditingFields ? 'Cancel' : 'Edit'}
                          </Button>
                        )}
                      </div>

                      {isEditingFields ? (
                        <form
                          onSubmit={(e) => handleSaveFields(e, dep.id)}
                          className="space-y-2.5"
                        >
                          {renderFieldEditor(depFieldDefs, fieldDraft)}
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 text-xs"
                              onClick={() => setEditingFieldsId(null)}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="submit"
                              size="sm"
                              className="h-7 text-xs"
                              disabled={busy}
                            >
                              Save Properties
                            </Button>
                          </div>
                        </form>
                      ) : (
                        <div className="space-y-2">
                          {fieldGroups.map((grp) => (
                            <div
                              key={grp.title}
                              className="rounded-md border bg-muted/20 p-2"
                            >
                              {(fieldGroups.length > 1 ||
                                grp.group !== null) && (
                                <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                                  {grp.title}
                                </div>
                              )}
                              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
                                {grp.items.map((item) => (
                                  <div key={item.key} className="min-w-0">
                                    <dt className="text-muted-foreground">
                                      {item.label}
                                    </dt>
                                    <dd className="mt-0.5 truncate font-medium">
                                      {item.value === undefined ? (
                                        <span className="text-muted-foreground/60">
                                          —
                                        </span>
                                      ) : item.fieldType === 'boolean' ? (
                                        item.value ? (
                                          'Yes'
                                        ) : (
                                          'No'
                                        )
                                      ) : item.fieldType === 'url' &&
                                        typeof item.value === 'string' &&
                                        /^https?:\/\//i.test(item.value) ? (
                                        <a
                                          href={item.value}
                                          target="_blank"
                                          rel="noreferrer"
                                          className="inline-flex items-center gap-1 underline"
                                        >
                                          Open link
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      ) : (
                                        String(item.value)
                                      )}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })
          )}

          {/* Add another stacked dependency on the same directed pair */}
          {canEdit && (
            <div className="pt-1">
              {addingNew ? (
                <form
                  onSubmit={handleCreateExtra}
                  className="space-y-3 rounded-lg border bg-card p-3.5"
                >
                  <div className="text-xs font-semibold">
                    Add another dependency ({source.name} → {target.name})
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Outage propagation</Label>
                    <Select
                      value={newType}
                      onValueChange={(v) => setNewType(v as DependencyType)}
                    >
                      <SelectTrigger className="h-8 text-xs">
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
                  <div className="space-y-1">
                    <Label className="text-xs">Tags</Label>
                    <div className="flex flex-wrap gap-1.5">
                      {manualDepTags.map((tag) => {
                        const active = newTagIds.includes(tag.id)
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            onClick={() =>
                              setNewTagIds((prev) =>
                                prev.includes(tag.id)
                                  ? prev.filter((id) => id !== tag.id)
                                  : [...prev, tag.id],
                              )
                            }
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium',
                              active
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-background text-muted-foreground',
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
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Impact description</Label>
                    <Input
                      required
                      className="h-8 text-xs"
                      value={newImpact}
                      onChange={(e) => setNewImpact(e.target.value)}
                      placeholder="e.g. Secondary business SLA impacted..."
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setAddingNew(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={busy}
                    >
                      Add Dependency
                    </Button>
                  </div>
                </form>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full gap-1.5 text-xs"
                  onClick={() => setAddingNew(true)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add another dependency on this link
                </Button>
              )}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
