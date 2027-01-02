import { useId, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ExternalLink, Eye, EyeOff, ListChecks, Plus, Trash2 } from 'lucide-react'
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
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  groupFieldsByPrefix,
  isValidCustomFieldKey,
  parseFieldKey,
  suggestCustomFieldKey,
} from '@/domain/field-groups'
import type {
  CustomFieldDef,
  CustomFieldType,
  CustomFieldValue,
  CustomFieldsMap,
  CustomFieldsPatch,
  TagScope,
} from '@/domain/schema'
import { cn } from '@/lib/utils'
import { createCustomFieldFn, updateCustomFieldFn } from '@/server/functions'

const FIELD_TYPES: ReadonlyArray<{
  readonly value: CustomFieldType
  readonly label: string
}> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'url', label: 'URL' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'select', label: 'Select' },
]

function inferFieldType(value: CustomFieldValue): CustomFieldType {
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  if (typeof value === 'string' && /^https?:\/\//i.test(value)) return 'url'
  return 'text'
}

function parseOptionsText(raw: string): Array<string> {
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),
  )
}

/** Apply a custom fields patch locally (for draft mode in creation dialogs). */
export function applyCustomFieldsPatch(
  current: CustomFieldsMap,
  patch: CustomFieldsPatch,
): CustomFieldsMap {
  const next: Record<string, CustomFieldValue> = { ...current }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete next[k]
    } else {
      next[k] = v
    }
  }
  return next
}

interface ShownEntry {
  readonly key: string
  readonly value: CustomFieldValue
  readonly def: CustomFieldDef | null
  readonly label: string
  readonly fieldType: CustomFieldType
}

interface EditEntry {
  readonly key: string
  readonly initialValue: CustomFieldValue
  readonly def: CustomFieldDef | null
  readonly label: string
  readonly fieldType: CustomFieldType
}

export interface PropertyEditorProps {
  readonly scope: TagScope
  readonly values: CustomFieldsMap
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly canEdit: boolean
  readonly canManageDefs: boolean
  readonly excludeKey?: (key: string) => boolean
  readonly onSavePatch: (patch: CustomFieldsPatch) => Promise<void>
  readonly onDefCreated?: (created: CustomFieldDef) => Promise<void> | void
  readonly onVisibilityChanged?: () => Promise<void> | void
  readonly showVisibilityToggle?: boolean
  readonly showSettingsLink?: boolean
  readonly nestedInForm?: boolean
  readonly compact?: boolean
}

export function PropertyEditor({
  scope,
  values,
  fieldDefs,
  canEdit,
  canManageDefs,
  excludeKey,
  onSavePatch,
  onDefCreated,
  onVisibilityChanged,
  showVisibilityToggle = true,
  showSettingsLink = true,
  nestedInForm = false,
  compact = false,
}: PropertyEditorProps) {
  const idPrefix = useId()
  const [mode, setMode] = useState<'view' | 'edit' | 'add'>('view')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [localDefs, setLocalDefs] = useState<Array<CustomFieldDef>>([])

  // Edit mode state
  const [editEntries, setEditEntries] = useState<ReadonlyArray<EditEntry>>([])
  const [editRaw, setEditRaw] = useState<Record<string, string | boolean>>({})
  const [touchedKeys, setTouchedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  )
  const [removedKeys, setRemovedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  )

  // Add mode state
  const [addSource, setAddSource] = useState<'existing' | 'new'>('existing')
  const [selectedDefKey, setSelectedDefKey] = useState('')
  const [newName, setNewName] = useState('')
  const [newKey, setNewKey] = useState('')
  const [newKeyEdited, setNewKeyEdited] = useState(false)
  const [newType, setNewType] = useState<CustomFieldType>('text')
  const [newOptionsText, setNewOptionsText] = useState('')
  const [addValueText, setAddValueText] = useState('')
  const [addValueBool, setAddValueBool] = useState(true)
  const [createdDefKey, setCreatedDefKey] = useState<string | null>(null)

  const allDefs = useMemo(() => {
    const byKey = new Map<string, CustomFieldDef>()
    for (const def of localDefs) {
      if (
        def.scope === scope &&
        def.computedRule === null &&
        !excludeKey?.(def.key)
      ) {
        byKey.set(def.key, def)
      }
    }
    for (const def of fieldDefs) {
      if (
        def.scope === scope &&
        def.computedRule === null &&
        !excludeKey?.(def.key)
      ) {
        byKey.set(def.key, def)
      }
    }
    return Array.from(byKey.values()).sort((a, b) =>
      a.label.localeCompare(b.label),
    )
  }, [fieldDefs, localDefs, scope, excludeKey])

  const defByKey = useMemo(
    () => new Map(allDefs.map((f) => [f.key, f])),
    [allDefs],
  )

  const shownEntries = useMemo<ReadonlyArray<ShownEntry>>(() => {
    const entries: Array<ShownEntry> = []
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || excludeKey?.(key)) continue
      const def = defByKey.get(key) ?? null
      entries.push({
        key,
        value,
        def,
        label: def ? def.label : parseFieldKey(key).leaf,
        fieldType: def ? def.fieldType : inferFieldType(value),
      })
    }
    return entries
  }, [values, defByKey, excludeKey])

  const shownGroups = useMemo(
    () => groupFieldsByPrefix(shownEntries),
    [shownEntries],
  )

  const unsetDefs = useMemo(
    () => allDefs.filter((f) => values[f.key] === undefined),
    [allDefs, values],
  )

  const selectedDef = useMemo(
    () => unsetDefs.find((f) => f.key === selectedDefKey) ?? unsetDefs[0] ?? null,
    [unsetDefs, selectedDefKey],
  )

  const parsedNewOptions = useMemo(
    () => parseOptionsText(newOptionsText),
    [newOptionsText],
  )

  const normalizedNewKey = newKey.trim().toLowerCase()
  const newKeyFormatInvalid =
    normalizedNewKey.length > 0 && !isValidCustomFieldKey(normalizedNewKey)
  const newKeyDuplicate =
    normalizedNewKey.length > 0 &&
    defByKey.has(normalizedNewKey) &&
    createdDefKey !== normalizedNewKey

  function cancelMode() {
    setMode('view')
    setError(null)
    setCreatedDefKey(null)
  }

  function startEdit() {
    const entries: Array<EditEntry> = shownEntries.map((e) => ({
      key: e.key,
      initialValue: e.value,
      def: e.def,
      label: e.label,
      fieldType: e.fieldType,
    }))
    const raw: Record<string, string | boolean> = {}
    for (const entry of entries) {
      raw[entry.key] =
        entry.fieldType === 'boolean'
          ? entry.initialValue === true
          : String(entry.initialValue)
    }
    setEditEntries(entries)
    setEditRaw(raw)
    setTouchedKeys(new Set())
    setRemovedKeys(new Set())
    setError(null)
    setMode('edit')
  }

  function startAdd() {
    const firstUnset = unsetDefs[0] ?? null
    const source: 'existing' | 'new' =
      firstUnset !== null ? 'existing' : canManageDefs ? 'new' : 'existing'
    setAddSource(source)
    setSelectedDefKey(firstUnset?.key ?? '')
    setNewName('')
    setNewKey('')
    setNewKeyEdited(false)
    setNewType('text')
    setNewOptionsText('')
    setAddValueText(
      source === 'existing' && firstUnset?.fieldType === 'select'
        ? (firstUnset.options[0] ?? '')
        : '',
    )
    setAddValueBool(true)
    setCreatedDefKey(null)
    setError(null)
    setMode('add')
  }

  function updateEditValue(key: string, nextValue: string | boolean) {
    setEditRaw((prev) => ({ ...prev, [key]: nextValue }))
    setTouchedKeys((prev) => {
      if (prev.has(key)) return prev
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }

  function markRemoved(key: string) {
    setRemovedKeys((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
  }

  function unmarkRemoved(key: string) {
    setRemovedKeys((prev) => {
      const next = new Set(prev)
      next.delete(key)
      return next
    })
  }

  async function handleToggleVisibility(def: CustomFieldDef) {
    setBusy(true)
    setError(null)
    try {
      const updated = await updateCustomFieldFn({
        data: { id: def.id, showOnGraph: !def.showOnGraph },
      })
      setLocalDefs((prev) => [
        ...prev.filter((d) => d.key !== updated.key),
        updated,
      ])
      await onVisibilityChanged?.()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to update map visibility.',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveEdit() {
    setError(null)
    const patch: Record<string, CustomFieldValue | null> = {}

    for (const key of removedKeys) {
      patch[key] = null
    }

    for (const entry of editEntries) {
      if (removedKeys.has(entry.key) || !touchedKeys.has(entry.key)) continue
      const raw = editRaw[entry.key]
      if (entry.fieldType === 'boolean') {
        const nextBool = raw === true
        if (nextBool !== entry.initialValue) {
          patch[entry.key] = nextBool
        }
        continue
      }
      const str = typeof raw === 'string' ? raw : ''
      const trimmed = str.trim()
      if (!trimmed) {
        patch[entry.key] = null
      } else if (entry.fieldType === 'number') {
        const num = Number(trimmed)
        if (!Number.isFinite(num)) {
          setError(`"${entry.label}" must be a valid number.`)
          return
        }
        if (num !== entry.initialValue) {
          patch[entry.key] = num
        }
      } else {
        if (str !== entry.initialValue) {
          patch[entry.key] = str
        }
      }
    }

    if (Object.keys(patch).length === 0) {
      setMode('view')
      return
    }

    setBusy(true)
    try {
      await onSavePatch(patch)
      setMode('view')
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save properties.',
      )
    } finally {
      setBusy(false)
    }
  }

  function parseTypedAddValue(
    fieldType: CustomFieldType,
    label: string,
  ): { readonly ok: true; readonly value: CustomFieldValue } | { readonly ok: false; readonly message: string } {
    if (fieldType === 'boolean') {
      return { ok: true, value: addValueBool }
    }
    const trimmed = addValueText.trim()
    if (!trimmed) {
      return {
        ok: false,
        message:
          fieldType === 'select'
            ? `Choose an option for "${label}".`
            : `Enter a value for "${label}".`,
      }
    }
    if (fieldType === 'number') {
      const num = Number(trimmed)
      if (!Number.isFinite(num)) {
        return { ok: false, message: `"${label}" must be a valid number.` }
      }
      return { ok: true, value: num }
    }
    return { ok: true, value: fieldType === 'select' ? trimmed : addValueText }
  }

  async function handleAddSubmit() {
    setError(null)

    if (addSource === 'existing') {
      if (!selectedDef) {
        setError('Choose a property to add.')
        return
      }
      const parsed = parseTypedAddValue(selectedDef.fieldType, selectedDef.label)
      if (!parsed.ok) {
        setError(parsed.message)
        return
      }
      setBusy(true)
      try {
        await onSavePatch({ [selectedDef.key]: parsed.value })
        setMode('view')
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to save property.',
        )
      } finally {
        setBusy(false)
      }
      return
    }

    // Creating a new definition (requires canManageDefs)
    if (!canManageDefs) {
      setError('Only admins and component owners can define new fields.')
      return
    }
    const label = newName.trim()
    const key = normalizedNewKey
    if (!label) {
      setError('Property name is required.')
      return
    }
    if (!isValidCustomFieldKey(key)) {
      setError(
        'Key must use lowercase letters, digits, underscores, and dots (e.g. net.protocol).',
      )
      return
    }
    if (createdDefKey !== key && defByKey.has(key)) {
      setError(
        `A field with key "${key}" already exists. Choose it under Existing field or pick another key.`,
      )
      return
    }
    if (newType === 'select' && parsedNewOptions.length === 0) {
      setError('Enter at least one option for a select property.')
      return
    }
    if (
      newType === 'select' &&
      !parsedNewOptions.includes(addValueText.trim())
    ) {
      setError(`Choose one of the options for "${label}".`)
      return
    }
    const parsed = parseTypedAddValue(newType, label)
    if (!parsed.ok) {
      setError(parsed.message)
      return
    }

    setBusy(true)
    let createdInThisAttempt = false
    try {
      if (createdDefKey !== key) {
        const created = await createCustomFieldFn({
          data: {
            scope,
            key,
            label,
            fieldType: newType,
            options: newType === 'select' ? parsedNewOptions : [],
            showOnGraph: false,
            computedRule: null,
          },
        })
        createdInThisAttempt = true
        setCreatedDefKey(created.key)
        setLocalDefs((prev) => [
          ...prev.filter((d) => d.key !== created.key),
          created,
        ])
        try {
          await onDefCreated?.(created)
        } catch {
          // Do not mask the value-save step if catalog refresh fails transiently.
        }
      }

      try {
        await onSavePatch({ [key]: parsed.value })
        setCreatedDefKey(null)
        setMode('view')
      } catch (saveErr) {
        const msg =
          saveErr instanceof Error
            ? saveErr.message
            : 'Failed to save property value.'
        setError(
          createdInThisAttempt || createdDefKey === key
            ? `Field "${label}" (${key}) was created, but saving its value failed: ${msg} You can retry saving the value without recreating the field.`
            : msg,
        )
      }
    } catch (defErr) {
      setError(
        defErr instanceof Error
          ? defErr.message
          : 'Failed to define custom field.',
      )
    } finally {
      setBusy(false)
    }
  }

  function handleSelectExistingField(nextKey: string) {
    setSelectedDefKey(nextKey)
    const def = unsetDefs.find((f) => f.key === nextKey)
    setAddValueText(
      def?.fieldType === 'select' ? (def.options[0] ?? '') : '',
    )
    setAddValueBool(true)
    setError(null)
  }

  function handleNewTypeChange(nextType: CustomFieldType) {
    setNewType(nextType)
    setAddValueText(
      nextType === 'select' ? (parsedNewOptions[0] ?? '') : '',
    )
    setAddValueBool(true)
    setError(null)
  }

  function handleNestedKeyDown(
    e: React.KeyboardEvent,
    action: () => Promise<void>,
  ) {
    if (!nestedInForm) return
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault()
      e.stopPropagation()
      void action()
    }
  }

  const editGroups = useMemo(
    () => groupFieldsByPrefix(editEntries),
    [editEntries],
  )

  const existingFieldId = `${idPrefix}-existing-field`
  const newNameId = `${idPrefix}-new-name`
  const newKeyId = `${idPrefix}-new-key`
  const newTypeId = `${idPrefix}-new-type`
  const newOptionsId = `${idPrefix}-new-options`
  const addValueId = `${idPrefix}-add-value`

  const addBody = (
    <div
      className="space-y-3 rounded-md border bg-muted/20 p-2.5"
      onKeyDown={(e) => handleNestedKeyDown(e, handleAddSubmit)}
    >
      {!canManageDefs && unsetDefs.length === 0 ? (
        <div className="space-y-2.5">
          <p className="text-xs text-muted-foreground">
            All defined {scope === 'node' ? 'node' : 'dependency'} fields are
            already set. Ask an admin or component owner to define more in{' '}
            <Link to="/settings" className="underline underline-offset-2">
              Settings
            </Link>
            .
          </p>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={cancelMode}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <>
          {canManageDefs && unsetDefs.length > 0 && createdDefKey === null && (
            <ToggleGroup
              type="single"
              variant="outline"
              value={addSource}
              onValueChange={(v) => {
                if (v !== 'existing' && v !== 'new') return
                setAddSource(v)
                setError(null)
                if (v === 'existing' && selectedDef) {
                  setAddValueText(
                    selectedDef.fieldType === 'select'
                      ? (selectedDef.options[0] ?? '')
                      : '',
                  )
                } else {
                  setAddValueText('')
                }
                setAddValueBool(true)
              }}
              className="grid w-full grid-cols-2"
              aria-label="Property source"
            >
              <ToggleGroupItem value="existing" className="h-7 text-xs">
                Existing field
              </ToggleGroupItem>
              <ToggleGroupItem value="new" className="h-7 text-xs">
                New field
              </ToggleGroupItem>
            </ToggleGroup>
          )}

          {addSource === 'existing' && selectedDef ? (
            <div className="space-y-2.5">
              <div className="space-y-1">
                <Label htmlFor={existingFieldId} className="text-xs">
                  Field
                </Label>
                <Select
                  value={selectedDef.key}
                  onValueChange={handleSelectExistingField}
                >
                  <SelectTrigger
                    id={existingFieldId}
                    className="h-8 w-full text-xs"
                  >
                    <SelectValue placeholder="Choose field" />
                  </SelectTrigger>
                  <SelectContent>
                    {unsetDefs.map((def) => (
                      <SelectItem key={def.id} value={def.key}>
                        {def.label}{' '}
                        <span className="font-mono text-[10px] text-muted-foreground">
                          ({def.key})
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {renderTypedValueInput({
                id: addValueId,
                fieldType: selectedDef.fieldType,
                options: selectedDef.options,
                textValue: addValueText,
                boolValue: addValueBool,
                onTextChange: setAddValueText,
                onBoolChange: setAddValueBool,
                disabled: busy,
              })}
            </div>
          ) : (
            <div className="space-y-2.5">
              {createdDefKey !== null && (
                <p className="text-[11px] font-medium text-foreground">
                  Definition created ({createdDefKey}). Fix or retry saving its
                  value below.
                </p>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={newNameId} className="text-xs">
                    Name
                  </Label>
                  <Input
                    id={newNameId}
                    className="h-8 text-xs"
                    placeholder="e.g. Protocol"
                    value={newName}
                    disabled={busy || createdDefKey !== null}
                    onChange={(e) => {
                      const next = e.target.value
                      setNewName(next)
                      if (!newKeyEdited) {
                        setNewKey(suggestCustomFieldKey(next))
                      }
                    }}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={newKeyId} className="text-xs">
                    Key
                  </Label>
                  <Input
                    id={newKeyId}
                    className="h-8 font-mono text-xs"
                    placeholder="e.g. net.protocol"
                    value={newKey}
                    disabled={busy || createdDefKey !== null}
                    aria-invalid={newKeyFormatInvalid || newKeyDuplicate}
                    onChange={(e) => {
                      setNewKeyEdited(true)
                      setNewKey(e.target.value)
                    }}
                  />
                  {newKeyFormatInvalid ? (
                    <p className="text-[11px] text-destructive">
                      Lowercase letters, digits, underscores, and dots only.
                    </p>
                  ) : newKeyDuplicate ? (
                    <p className="text-[11px] text-destructive">
                      Key already exists for this scope.
                    </p>
                  ) : (
                    <p className="text-[10px] text-muted-foreground">
                      Dots group fields (e.g. net.protocol).
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <Label htmlFor={newTypeId} className="text-xs">
                  Type
                </Label>
                <Select
                  value={newType}
                  disabled={busy || createdDefKey !== null}
                  onValueChange={(v) =>
                    handleNewTypeChange(v as CustomFieldType)
                  }
                >
                  <SelectTrigger id={newTypeId} className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FIELD_TYPES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {newType === 'select' && (
                <div className="space-y-1">
                  <Label htmlFor={newOptionsId} className="text-xs">
                    Options (comma-separated)
                  </Label>
                  <Input
                    id={newOptionsId}
                    className="h-8 text-xs"
                    placeholder="REST, gRPC, Kafka"
                    value={newOptionsText}
                    disabled={busy || createdDefKey !== null}
                    onChange={(e) => {
                      const next = e.target.value
                      setNewOptionsText(next)
                      const opts = parseOptionsText(next)
                      if (opts.length > 0 && !opts.includes(addValueText)) {
                        setAddValueText(opts[0]!)
                      } else if (opts.length === 0) {
                        setAddValueText('')
                      }
                    }}
                  />
                </div>
              )}

              {renderTypedValueInput({
                id: addValueId,
                fieldType: newType,
                options: parsedNewOptions,
                textValue: addValueText,
                boolValue: addValueBool,
                onTextChange: setAddValueText,
                onBoolChange: setAddValueBool,
                disabled: busy,
              })}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              disabled={busy}
              onClick={cancelMode}
            >
              Cancel
            </Button>
            <Button
              type={nestedInForm ? 'button' : 'submit'}
              size="sm"
              className="h-7 text-xs"
              disabled={busy}
              onClick={nestedInForm ? () => void handleAddSubmit() : undefined}
            >
              {createdDefKey !== null ? 'Retry saving value' : 'Add property'}
            </Button>
          </div>
        </>
      )}
    </div>
  )

  const editBody = (
    <div
      className="space-y-2.5"
      onKeyDown={(e) => handleNestedKeyDown(e, handleSaveEdit)}
    >
      {editGroups.map((grp) => (
        <div
          key={grp.title}
          className="space-y-2 rounded-md border bg-muted/20 p-2.5"
        >
          {(editGroups.length > 1 || grp.group !== null) && (
            <div className="font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {grp.title}
            </div>
          )}
          {grp.items.map((entry) => {
            const inputId = `${idPrefix}-edit-${entry.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`
            const isRemoved = removedKeys.has(entry.key)
            if (isRemoved) {
              return (
                <div
                  key={entry.key}
                  className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground"
                >
                  <span className="min-w-0 truncate line-through">
                    {entry.label}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-xs"
                    disabled={busy}
                    onClick={() => unmarkRemoved(entry.key)}
                  >
                    Undo
                  </Button>
                </div>
              )
            }

            if (entry.fieldType === 'boolean') {
              return (
                <div
                  key={entry.key}
                  className="flex items-center justify-between gap-2"
                >
                  <Label
                    htmlFor={inputId}
                    className="min-w-0 flex-1 truncate text-xs"
                    title={entry.key}
                  >
                    {entry.label}
                    {!entry.def && entry.key !== entry.label && (
                      <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">
                        {entry.key}
                      </span>
                    )}
                  </Label>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Switch
                      id={inputId}
                      checked={editRaw[entry.key] === true}
                      disabled={busy}
                      onCheckedChange={(checked) =>
                        updateEditValue(entry.key, checked)
                      }
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${entry.label}`}
                      disabled={busy}
                      onClick={() => markRemoved(entry.key)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              )
            }

            if (entry.fieldType === 'select' && entry.def) {
              const currentStr =
                typeof editRaw[entry.key] === 'string'
                  ? (editRaw[entry.key] as string)
                  : ''
              const selectOpts =
                currentStr && !entry.def.options.includes(currentStr)
                  ? [currentStr, ...entry.def.options]
                  : entry.def.options
              return (
                <div key={entry.key} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor={inputId}
                      className="min-w-0 truncate text-xs"
                      title={entry.key}
                    >
                      {entry.label}
                    </Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                      aria-label={`Remove ${entry.label}`}
                      disabled={busy}
                      onClick={() => markRemoved(entry.key)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                  <Select
                    value={currentStr}
                    disabled={busy}
                    onValueChange={(v) => updateEditValue(entry.key, v)}
                  >
                    <SelectTrigger
                      id={inputId}
                      className="h-8 w-full text-xs"
                    >
                      <SelectValue placeholder="Choose value" />
                    </SelectTrigger>
                    <SelectContent>
                      {selectOpts.map((opt) => (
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
              <div key={entry.key} className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Label
                    htmlFor={inputId}
                    className="min-w-0 truncate text-xs"
                    title={entry.key}
                  >
                    {entry.label}
                    {(entry.def
                      ? parseFieldKey(entry.key).leaf !== entry.label
                      : entry.key !== entry.label) && (
                      <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">
                        {entry.def ? parseFieldKey(entry.key).leaf : entry.key}
                      </span>
                    )}
                  </Label>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                    aria-label={`Remove ${entry.label}`}
                    disabled={busy}
                    onClick={() => markRemoved(entry.key)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <Input
                  id={inputId}
                  type={
                    entry.fieldType === 'number'
                      ? 'number'
                      : entry.fieldType === 'url'
                        ? 'url'
                        : 'text'
                  }
                  step={entry.fieldType === 'number' ? 'any' : undefined}
                  className="h-8 text-xs"
                  disabled={busy}
                  value={
                    typeof editRaw[entry.key] === 'string'
                      ? (editRaw[entry.key] as string)
                      : ''
                  }
                  onChange={(e) => updateEditValue(entry.key, e.target.value)}
                />
              </div>
            )
          })}
        </div>
      ))}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 text-xs"
          disabled={busy}
          onClick={cancelMode}
        >
          Cancel
        </Button>
        <Button
          type={nestedInForm ? 'button' : 'submit'}
          size="sm"
          className="h-7 text-xs"
          disabled={busy}
          onClick={nestedInForm ? () => void handleSaveEdit() : undefined}
        >
          Save Properties
        </Button>
      </div>
    </div>
  )

  return (
    <div className={cn('space-y-2', compact && 'space-y-1.5')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <ListChecks className="h-3 w-3 shrink-0" />
          Properties
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {showSettingsLink && (
            <Link
              to="/settings"
              className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Manage in Settings
            </Link>
          )}
          {mode === 'view' && canEdit && shownEntries.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              disabled={busy}
              onClick={startEdit}
            >
              Edit
            </Button>
          )}
          {mode === 'view' && canEdit && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 gap-1 px-2 text-xs"
              disabled={busy}
              onClick={startAdd}
            >
              <Plus className="h-3 w-3" />
              Add property
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      )}

      {mode === 'add' ? (
        nestedInForm ? (
          addBody
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleAddSubmit()
            }}
          >
            {addBody}
          </form>
        )
      ) : mode === 'edit' ? (
        nestedInForm ? (
          editBody
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleSaveEdit()
            }}
          >
            {editBody}
          </form>
        )
      ) : shownEntries.length === 0 ? (
        <p className="text-xs text-muted-foreground">No properties set.</p>
      ) : (
        <div className="space-y-2">
          {shownGroups.map((grp) => (
            <div
              key={grp.title}
              className="rounded-md border bg-muted/20 p-2.5"
            >
              {(shownGroups.length > 1 || grp.group !== null) && (
                <div className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {grp.title}
                </div>
              )}
              <dl className="grid grid-cols-1 gap-x-3 gap-y-2 text-xs min-[440px]:grid-cols-2">
                {grp.items.map((item) => (
                  <div key={item.key} className="min-w-0">
                    <dt className="flex items-center justify-between gap-1.5 text-muted-foreground">
                      <span className="truncate" title={item.key}>
                        {item.label}
                      </span>
                      {showVisibilityToggle && item.def ? (
                        canManageDefs ? (
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={item.def.showOnGraph}
                            aria-label={
                              item.def.showOnGraph
                                ? `Hide ${item.label} on map`
                                : `Show ${item.label} on map`
                            }
                            title={
                              item.def.showOnGraph
                                ? 'Shown on map (click to hide)'
                                : 'Hidden on map (click to show on map)'
                            }
                            onClick={() => void handleToggleVisibility(item.def!)}
                            className="inline-flex shrink-0 items-center rounded-xs p-0.5 text-muted-foreground/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {item.def.showOnGraph ? (
                              <Eye className="h-3.5 w-3.5 text-primary" />
                            ) : (
                              <EyeOff className="h-3.5 w-3.5 opacity-50" />
                            )}
                          </button>
                        ) : (
                          item.def.showOnGraph && (
                            <span
                              title="Shown on map"
                              aria-label="Shown on map"
                              className="inline-flex shrink-0 items-center text-muted-foreground/75"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </span>
                          )
                        )
                      ) : null}
                    </dt>
                    <dd
                      className="mt-0.5 truncate font-medium"
                      title={String(item.value)}
                    >
                      {item.fieldType === 'boolean' ? (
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
                          className="inline-flex items-center gap-1 underline underline-offset-2"
                        >
                          Open link
                          <ExternalLink className="h-3 w-3 shrink-0" />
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
  )
}

function renderTypedValueInput({
  id,
  fieldType,
  options,
  textValue,
  boolValue,
  onTextChange,
  onBoolChange,
  disabled,
}: {
  readonly id: string
  readonly fieldType: CustomFieldType
  readonly options: ReadonlyArray<string>
  readonly textValue: string
  readonly boolValue: boolean
  readonly onTextChange: (next: string) => void
  readonly onBoolChange: (next: boolean) => void
  readonly disabled: boolean
}) {
  if (fieldType === 'boolean') {
    return (
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <Label htmlFor={id} className="text-xs">
          Value
        </Label>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {boolValue ? 'Yes' : 'No'}
          </span>
          <Switch
            id={id}
            checked={boolValue}
            disabled={disabled}
            onCheckedChange={onBoolChange}
          />
        </div>
      </div>
    )
  }

  if (fieldType === 'select') {
    return (
      <div className="space-y-1">
        <Label htmlFor={id} className="text-xs">
          Value
        </Label>
        <Select
          value={textValue}
          disabled={disabled || options.length === 0}
          onValueChange={onTextChange}
        >
          <SelectTrigger id={id} className="h-8 w-full text-xs">
            <SelectValue
              placeholder={
                options.length === 0
                  ? 'Enter options above first'
                  : 'Choose option'
              }
            />
          </SelectTrigger>
          <SelectContent>
            {options.map((opt) => (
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
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        Value
      </Label>
      <Input
        id={id}
        type={
          fieldType === 'number'
            ? 'number'
            : fieldType === 'url'
              ? 'url'
              : 'text'
        }
        step={fieldType === 'number' ? 'any' : undefined}
        className="h-8 text-xs"
        disabled={disabled}
        placeholder={
          fieldType === 'url'
            ? 'https://example.com'
            : fieldType === 'number'
              ? 'e.g. 500'
              : 'Enter value'
        }
        value={textValue}
        onChange={(e) => onTextChange(e.target.value)}
      />
    </div>
  )
}
