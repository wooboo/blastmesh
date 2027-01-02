import { useEffect, useId, useMemo, useRef, useState } from 'react'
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

const FIELD_TYPES: ReadonlyArray<readonly [CustomFieldType, string]> = [
  ['text', 'Text'],
  ['number', 'Number'],
  ['url', 'URL'],
  ['boolean', 'Boolean'],
  ['select', 'Select'],
]

function inferUndefinedEditType(value: CustomFieldValue): CustomFieldType {
  if (typeof value === 'boolean') return 'boolean'
  if (typeof value === 'number') return 'number'
  return 'text'
}

function parseOptionsText(raw: string): Array<string> {
  return Array.from(new Set(raw.split(',').map((s) => s.trim()).filter(Boolean)))
}

function defaultValueFor(fieldType: CustomFieldType, options: ReadonlyArray<string>): string | boolean {
  if (fieldType === 'boolean') return true
  if (fieldType === 'select') return options[0] ?? ''
  return ''
}

function parseFieldValue(
  fieldType: CustomFieldType,
  raw: string | boolean,
  label: string,
  allowEmpty: boolean,
): { readonly ok: true; readonly value: CustomFieldValue | null } | { readonly ok: false; readonly message: string } {
  if (fieldType === 'boolean') return { ok: true, value: raw === true }
  const str = typeof raw === 'string' ? raw : ''
  const trimmed = str.trim()
  if (!trimmed) {
    if (allowEmpty) return { ok: true, value: null }
    return {
      ok: false,
      message: fieldType === 'select' ? `Choose an option for "${label}".` : `Enter a value for "${label}".`,
    }
  }
  if (fieldType === 'number') {
    const num = Number(trimmed)
    return Number.isFinite(num)
      ? { ok: true, value: num }
      : { ok: false, message: `"${label}" must be a valid number.` }
  }
  return { ok: true, value: fieldType === 'select' ? trimmed : str }
}

function FieldValueInput({
  id,
  fieldType,
  options,
  value,
  disabled,
  onChange,
}: {
  readonly id: string
  readonly fieldType: CustomFieldType
  readonly options: ReadonlyArray<string>
  readonly value: string | boolean
  readonly disabled: boolean
  readonly onChange: (next: string | boolean) => void
}) {
  if (fieldType === 'boolean') {
    return <Switch id={id} checked={value === true} disabled={disabled} onCheckedChange={onChange} />
  }
  const strValue = typeof value === 'string' ? value : ''
  if (fieldType === 'select') {
    const opts = strValue && !options.includes(strValue) ? [strValue, ...options] : options
    return (
      <Select value={strValue} disabled={disabled || opts.length === 0} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-8 w-full text-xs">
          <SelectValue placeholder={opts.length === 0 ? 'Enter options above first' : 'Choose option'} />
        </SelectTrigger>
        <SelectContent>
          {opts.map((opt) => (
            <SelectItem key={opt} value={opt}>{opt}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  return (
    <Input
      id={id}
      type={fieldType === 'number' ? 'number' : fieldType === 'url' ? 'url' : 'text'}
      step={fieldType === 'number' ? 'any' : undefined}
      className="h-8 text-xs"
      disabled={disabled}
      placeholder={fieldType === 'url' ? 'https://example.com' : fieldType === 'number' ? 'e.g. 500' : 'Enter value'}
      value={strValue}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function ValueFieldRow({
  id,
  label,
  fieldType,
  options,
  value,
  disabled,
  onChange,
  action,
  labelTitle,
}: {
  readonly id: string
  readonly label: React.ReactNode
  readonly fieldType: CustomFieldType
  readonly options: ReadonlyArray<string>
  readonly value: string | boolean
  readonly disabled: boolean
  readonly onChange: (next: string | boolean) => void
  readonly action?: React.ReactNode
  readonly labelTitle?: string
}) {
  const labelEl = (
    <Label htmlFor={id} className="min-w-0 truncate text-xs" title={labelTitle}>
      {label}
    </Label>
  )
  const inputEl = (
    <FieldValueInput
      id={id}
      fieldType={fieldType}
      options={options}
      value={value}
      disabled={disabled}
      onChange={onChange}
    />
  )
  if (fieldType === 'boolean') {
    return (
      <div className="flex items-center justify-between gap-2">
        {labelEl}
        <div className="flex shrink-0 items-center gap-1.5">
          {inputEl}
          {action}
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        {labelEl}
        {action}
      </div>
      {inputEl}
    </div>
  )
}

export interface PropertyEditorProps {
  readonly scope: TagScope
  readonly values: CustomFieldsMap
  readonly fieldDefs: ReadonlyArray<CustomFieldDef>
  readonly canEdit: boolean
  readonly canManageDefs: boolean
  /** Skip keys that have no definition when this returns true (e.g. isJobField on nodes). */
  readonly excludeUndefinedKey?: (key: string) => boolean
  readonly onSavePatch: (patch: CustomFieldsPatch) => Promise<void>
  readonly onDefsChanged?: () => Promise<void> | void
  readonly onEditingChange?: (editing: boolean) => void
  /** Render inside an outer <form> (create dialogs): avoids nested forms and hides eye/Settings chrome. */
  readonly nestedInForm?: boolean
}

export function PropertyEditor({
  scope,
  values,
  fieldDefs,
  canEdit,
  canManageDefs,
  excludeUndefinedKey,
  onSavePatch,
  onDefsChanged,
  onEditingChange,
  nestedInForm = false,
}: PropertyEditorProps) {
  const idPrefix = useId()
  const [mode, setMode] = useState<'view' | 'edit' | 'add'>('view')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [editKeys, setEditKeys] = useState<ReadonlyArray<string>>([])
  const [editInitialRaw, setEditInitialRaw] = useState<Record<string, string | boolean>>({})
  const [editRaw, setEditRaw] = useState<Record<string, string | boolean>>({})
  const [removedKeys, setRemovedKeys] = useState<ReadonlySet<string>>(() => new Set())

  const [addSource, setAddSource] = useState<'existing' | 'new'>('existing')
  const [selectedDefKey, setSelectedDefKey] = useState('')
  const [newName, setNewName] = useState('')
  const [newKey, setNewKey] = useState('')
  const [newKeyEdited, setNewKeyEdited] = useState(false)
  const [newType, setNewType] = useState<CustomFieldType>('text')
  const [newOptionsText, setNewOptionsText] = useState('')
  const [addValue, setAddValue] = useState<string | boolean>('')
  const [createdDefKey, setCreatedDefKey] = useState<string | null>(null)

  const onEditingChangeRef = useRef(onEditingChange)
  onEditingChangeRef.current = onEditingChange
  useEffect(() => {
    onEditingChangeRef.current?.(mode !== 'view')
  }, [mode])
  useEffect(() => () => onEditingChangeRef.current?.(false), [])

  const scopeDefs = useMemo(
    () =>
      fieldDefs
        .filter((f) => f.scope === scope && f.computedRule === null)
        .sort((a, b) => a.label.localeCompare(b.label)),
    [fieldDefs, scope],
  )
  const defByKey = useMemo(() => new Map(scopeDefs.map((f) => [f.key, f])), [scopeDefs])

  const shownEntries = useMemo(
    () =>
      Object.entries(values).flatMap(([key, value]) => {
        if (value === undefined) return []
        const def = defByKey.get(key) ?? null
        if (!def && excludeUndefinedKey?.(key)) return []
        return [
          {
            key,
            value,
            def,
            label: def ? def.label : parseFieldKey(key).leaf,
            editType: def ? def.fieldType : inferUndefinedEditType(value),
          },
        ]
      }),
    [values, defByKey, excludeUndefinedKey],
  )

  const shownGroups = useMemo(() => groupFieldsByPrefix(shownEntries), [shownEntries])
  const unsetDefs = useMemo(() => scopeDefs.filter((f) => values[f.key] === undefined), [scopeDefs, values])
  const selectedDef = useMemo(() => unsetDefs.find((f) => f.key === selectedDefKey) ?? null, [unsetDefs, selectedDefKey])
  const parsedNewOptions = useMemo(() => parseOptionsText(newOptionsText), [newOptionsText])

  const normalizedNewKey = newKey.trim().toLowerCase()
  const newKeyFormatInvalid = normalizedNewKey.length > 0 && !isValidCustomFieldKey(normalizedNewKey)
  const newKeyDuplicate = normalizedNewKey.length > 0 && defByKey.has(normalizedNewKey) && createdDefKey !== normalizedNewKey

  function cancelMode() {
    setMode('view')
    setError(null)
    setCreatedDefKey(null)
  }

  function startEdit() {
    const initialRaw: Record<string, string | boolean> = {}
    for (const entry of shownEntries) {
      initialRaw[entry.key] = entry.editType === 'boolean' ? entry.value === true : String(entry.value)
    }
    setEditKeys(shownEntries.map((e) => e.key))
    setEditInitialRaw(initialRaw)
    setEditRaw({ ...initialRaw })
    setRemovedKeys(new Set())
    setError(null)
    setMode('edit')
  }

  function startAdd() {
    const firstUnset = unsetDefs[0] ?? null
    const source: 'existing' | 'new' = firstUnset ? 'existing' : canManageDefs ? 'new' : 'existing'
    setAddSource(source)
    setSelectedDefKey(firstUnset?.key ?? '')
    setNewName('')
    setNewKey('')
    setNewKeyEdited(false)
    setNewType('text')
    setNewOptionsText('')
    setAddValue(source === 'existing' && firstUnset ? defaultValueFor(firstUnset.fieldType, firstUnset.options) : '')
    setCreatedDefKey(null)
    setError(null)
    setMode('add')
  }

  function toggleRemoved(key: string, removed: boolean) {
    setRemovedKeys((prev) => {
      const next = new Set(prev)
      if (removed) next.add(key)
      else next.delete(key)
      return next
    })
  }

  async function handleToggleVisibility(def: CustomFieldDef) {
    setBusy(true)
    setError(null)
    try {
      await updateCustomFieldFn({ data: { id: def.id, showOnGraph: !def.showOnGraph } })
      await onDefsChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update map visibility.')
    } finally {
      setBusy(false)
    }
  }

  async function handleSaveEdit() {
    setError(null)
    const patch: Record<string, CustomFieldValue | null> = {}
    for (const key of removedKeys) patch[key] = null

    for (const key of editKeys) {
      if (removedKeys.has(key)) continue
      const raw = editRaw[key] ?? ''
      if (raw === editInitialRaw[key]) continue
      const def = defByKey.get(key) ?? null
      const fieldType = def ? def.fieldType : inferUndefinedEditType(values[key] ?? '')
      const parsed = parseFieldValue(fieldType, raw, def ? def.label : parseFieldKey(key).leaf, true)
      if (!parsed.ok) {
        setError(parsed.message)
        return
      }
      patch[key] = parsed.value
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
      setError(err instanceof Error ? err.message : 'Failed to save properties.')
    } finally {
      setBusy(false)
    }
  }

  async function handleAddSubmit() {
    setError(null)

    if (addSource === 'existing') {
      if (!selectedDef) {
        setError('Choose a property to add.')
        return
      }
      const parsed = parseFieldValue(selectedDef.fieldType, addValue, selectedDef.label, false)
      if (!parsed.ok || parsed.value === null) {
        setError(parsed.ok ? 'Enter a value.' : parsed.message)
        return
      }
      setBusy(true)
      try {
        await onSavePatch({ [selectedDef.key]: parsed.value })
        setMode('view')
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save property.')
      } finally {
        setBusy(false)
      }
      return
    }

    const label = newName.trim()
    const key = normalizedNewKey
    if (!label) return setError('Property name is required.')
    if (!isValidCustomFieldKey(key)) {
      return setError('Key must use lowercase letters, digits, underscores, and dots (e.g. net.protocol).')
    }
    if (createdDefKey !== key && defByKey.has(key)) {
      return setError(`A field with key "${key}" already exists. Choose it under Existing field or pick another key.`)
    }
    if (newType === 'select' && parsedNewOptions.length === 0) {
      return setError('Enter at least one option for a select property.')
    }
    if (newType === 'select' && !parsedNewOptions.includes(String(addValue).trim())) {
      return setError(`Choose one of the options for "${label}".`)
    }
    const parsed = parseFieldValue(newType, addValue, label, false)
    if (!parsed.ok || parsed.value === null) {
      return setError(parsed.ok ? 'Enter a value.' : parsed.message)
    }

    setBusy(true)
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
        setCreatedDefKey(created.key)
        try {
          await onDefsChanged?.()
        } catch {
          // Do not block saving the value if catalog refresh fails transiently.
        }
      }

      try {
        await onSavePatch({ [key]: parsed.value })
        setCreatedDefKey(null)
        setMode('view')
      } catch (saveErr) {
        const msg = saveErr instanceof Error ? saveErr.message : 'Failed to save property value.'
        setError(
          `Field "${label}" (${key}) was created, but saving its value failed: ${msg} You can retry saving the value without recreating the field.`,
        )
      }
    } catch (defErr) {
      setError(defErr instanceof Error ? defErr.message : 'Failed to define custom field.')
    } finally {
      setBusy(false)
    }
  }

  const editGroups = useMemo(
    () =>
      groupFieldsByPrefix(
        editKeys.map((key) => {
          const def = defByKey.get(key) ?? null
          const initialRaw = editInitialRaw[key]
          const editType: CustomFieldType = def
            ? def.fieldType
            : typeof initialRaw === 'boolean'
              ? 'boolean'
              : typeof values[key] === 'number'
                ? 'number'
                : 'text'
          return { key, def, label: def ? def.label : parseFieldKey(key).leaf, editType }
        }),
      ),
    [editKeys, editInitialRaw, defByKey, values],
  )

  const wrapForm = (body: React.ReactNode, onSubmit: () => Promise<void>) =>
    nestedInForm ? (
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
            e.preventDefault()
            e.stopPropagation()
            void onSubmit()
          }
        }}
      >
        {body}
      </div>
    ) : (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void onSubmit()
        }}
      >
        {body}
      </form>
    )

  const addValueId = `${idPrefix}-add-value`
  const activeAddType = addSource === 'existing' ? selectedDef?.fieldType ?? null : newType
  const activeAddOptions = addSource === 'existing' ? (selectedDef?.options ?? []) : parsedNewOptions

  return (
    <div className={cn('space-y-2', nestedInForm && 'space-y-1.5')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <ListChecks className="h-3 w-3 shrink-0" />
          Properties
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {!nestedInForm && (
            <Link
              to="/settings"
              className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Manage in Settings
            </Link>
          )}
          {mode === 'view' && canEdit && shownEntries.length > 0 && (
            <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={startEdit}>
              Edit
            </Button>
          )}
          {mode === 'view' && canEdit && (
            <Button type="button" variant="outline" size="sm" className="h-6 gap-1 px-2 text-xs" disabled={busy} onClick={startAdd}>
              <Plus className="h-3 w-3" />
              Add property
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {mode === 'add' ? (
        wrapForm(
          <div className="space-y-3 rounded-md border bg-muted/20 p-2.5">
            {!canManageDefs && unsetDefs.length === 0 ? (
              <div className="space-y-2.5">
                <p className="text-xs text-muted-foreground">
                  All defined {scope === 'node' ? 'node' : 'dependency'} fields are already set. Ask an admin or component owner to define more in{' '}
                  <Link to="/settings" className="underline underline-offset-2">Settings</Link>.
                </p>
                <div className="flex justify-end">
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={cancelMode}>Cancel</Button>
                </div>
              </div>
            ) : (
              <>
                {canManageDefs && (unsetDefs.length > 0 || addSource === 'existing') && createdDefKey === null && (
                  <ToggleGroup
                    type="single"
                    variant="outline"
                    value={addSource}
                    onValueChange={(v) => {
                      if (v !== 'existing' && v !== 'new') return
                      setAddSource(v)
                      setError(null)
                      setAddValue(
                        v === 'existing' && selectedDef
                          ? defaultValueFor(selectedDef.fieldType, selectedDef.options)
                          : defaultValueFor(newType, parsedNewOptions),
                      )
                    }}
                    className="grid w-full grid-cols-2"
                    aria-label="Property source"
                  >
                    <ToggleGroupItem value="existing" className="h-7 text-xs">Existing field</ToggleGroupItem>
                    <ToggleGroupItem value="new" className="h-7 text-xs">New field</ToggleGroupItem>
                  </ToggleGroup>
                )}

                {addSource === 'existing' ? (
                  <div className="space-y-1">
                    <Label htmlFor={`${idPrefix}-existing-field`} className="text-xs">Field</Label>
                    <Select
                      value={selectedDef?.key ?? ''}
                      disabled={busy || unsetDefs.length === 0}
                      onValueChange={(nextKey) => {
                        setSelectedDefKey(nextKey)
                        const def = unsetDefs.find((f) => f.key === nextKey) ?? null
                        setAddValue(def ? defaultValueFor(def.fieldType, def.options) : '')
                        setError(null)
                      }}
                    >
                      <SelectTrigger id={`${idPrefix}-existing-field`} className="h-8 w-full text-xs">
                        <SelectValue placeholder={unsetDefs.length === 0 ? 'All defined fields are already set' : 'Choose field'} />
                      </SelectTrigger>
                      <SelectContent>
                        {unsetDefs.map((def) => (
                          <SelectItem key={def.id} value={def.key}>
                            {def.label}{' '}
                            <span className="font-mono text-[10px] text-muted-foreground">({def.key})</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {!selectedDef && selectedDefKey !== '' && (
                      <p className="text-[11px] text-muted-foreground">That field is now set. Choose another field.</p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {createdDefKey !== null && (
                      <p className="text-[11px] font-medium text-foreground">
                        Definition created ({createdDefKey}). Fix or retry saving its value below.
                      </p>
                    )}
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor={`${idPrefix}-new-name`} className="text-xs">Name</Label>
                        <Input
                          id={`${idPrefix}-new-name`}
                          className="h-8 text-xs"
                          placeholder="e.g. Protocol"
                          value={newName}
                          disabled={busy || createdDefKey !== null}
                          onChange={(e) => {
                            const next = e.target.value
                            setNewName(next)
                            if (!newKeyEdited) setNewKey(suggestCustomFieldKey(next))
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`${idPrefix}-new-key`} className="text-xs">Key</Label>
                        <Input
                          id={`${idPrefix}-new-key`}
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
                          <p className="text-[11px] text-destructive">Lowercase letters, digits, underscores, and dots only.</p>
                        ) : newKeyDuplicate ? (
                          <p className="text-[11px] text-destructive">Key already exists for this scope.</p>
                        ) : (
                          <p className="text-[10px] text-muted-foreground">Dots group fields (e.g. net.protocol).</p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor={`${idPrefix}-new-type`} className="text-xs">Type</Label>
                      <Select
                        value={newType}
                        disabled={busy || createdDefKey !== null}
                        onValueChange={(v) => {
                          const nextType = v as CustomFieldType
                          setNewType(nextType)
                          setAddValue(defaultValueFor(nextType, parsedNewOptions))
                          setError(null)
                        }}
                      >
                        <SelectTrigger id={`${idPrefix}-new-type`} className="h-8 w-full text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FIELD_TYPES.map(([val, lbl]) => (
                            <SelectItem key={val} value={val}>{lbl}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>

                    {newType === 'select' && (
                      <div className="space-y-1">
                        <Label htmlFor={`${idPrefix}-new-options`} className="text-xs">Options (comma-separated)</Label>
                        <Input
                          id={`${idPrefix}-new-options`}
                          className="h-8 text-xs"
                          placeholder="REST, gRPC, Kafka"
                          value={newOptionsText}
                          disabled={busy || createdDefKey !== null}
                          onChange={(e) => {
                            const next = e.target.value
                            setNewOptionsText(next)
                            const opts = parseOptionsText(next)
                            const cur = typeof addValue === 'string' ? addValue : ''
                            setAddValue(opts.length > 0 && !opts.includes(cur) ? opts[0]! : opts.length === 0 ? '' : cur)
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {activeAddType && (
                  <ValueFieldRow
                    id={addValueId}
                    label="Value"
                    fieldType={activeAddType}
                    options={activeAddOptions}
                    value={addValue}
                    disabled={busy}
                    onChange={setAddValue}
                  />
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-1">
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={cancelMode}>
                    Cancel
                  </Button>
                  <Button
                    type={nestedInForm ? 'button' : 'submit'}
                    size="sm"
                    className="h-7 text-xs"
                    disabled={busy || (addSource === 'existing' && !selectedDef)}
                    onClick={nestedInForm ? () => void handleAddSubmit() : undefined}
                  >
                    {createdDefKey !== null ? 'Retry saving value' : 'Add property'}
                  </Button>
                </div>
              </>
            )}
          </div>,
          handleAddSubmit,
        )
      ) : mode === 'edit' ? (
        wrapForm(
          <div className="space-y-2.5">
            {editGroups.map((grp) => (
              <div key={grp.title} className="space-y-2 rounded-md border bg-muted/20 p-2.5">
                {(editGroups.length > 1 || grp.group !== null) && (
                  <div className="font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {grp.title}
                  </div>
                )}
                {grp.items.map((entry) => {
                  const inputId = `${idPrefix}-edit-${entry.key.replace(/[^a-zA-Z0-9_-]/g, '_')}`
                  if (removedKeys.has(entry.key)) {
                    return (
                      <div key={entry.key} className="flex items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate line-through">{entry.label}</span>
                        <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-xs" disabled={busy} onClick={() => toggleRemoved(entry.key, false)}>
                          Undo
                        </Button>
                      </div>
                    )
                  }
                  const keyHint = entry.def ? parseFieldKey(entry.key).leaf : entry.key
                  return (
                    <ValueFieldRow
                      key={entry.key}
                      id={inputId}
                      labelTitle={entry.key}
                      label={
                        <>
                          {entry.label}
                          {keyHint !== entry.label && (
                            <span className="ml-1.5 font-mono text-[10px] font-normal text-muted-foreground">
                              {keyHint}
                            </span>
                          )}
                        </>
                      }
                      fieldType={entry.editType}
                      options={entry.def?.options ?? []}
                      value={editRaw[entry.key] ?? ''}
                      disabled={busy}
                      onChange={(next) => setEditRaw((prev) => ({ ...prev, [entry.key]: next }))}
                      action={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
                          aria-label={`Remove ${entry.label}`}
                          disabled={busy}
                          onClick={() => toggleRemoved(entry.key, true)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      }
                    />
                  )
                })}
              </div>
            ))}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={cancelMode}>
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
          </div>,
          handleSaveEdit,
        )
      ) : shownEntries.length === 0 ? (
        <p className="text-xs text-muted-foreground">No properties set.</p>
      ) : (
        <div className="space-y-2">
          {shownGroups.map((grp) => (
            <div key={grp.title} className="rounded-md border bg-muted/20 p-2.5">
              {(shownGroups.length > 1 || grp.group !== null) && (
                <div className="mb-1.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  {grp.title}
                </div>
              )}
              <dl className="grid grid-cols-1 gap-x-3 gap-y-2 text-xs min-[440px]:grid-cols-2">
                {grp.items.map((item) => (
                  <div key={item.key} className="min-w-0">
                    <dt className="flex items-center justify-between gap-1.5 text-muted-foreground">
                      <span className="truncate" title={item.key}>{item.label}</span>
                      {!nestedInForm && item.def ? (
                        canManageDefs ? (
                          <button
                            type="button"
                            disabled={busy}
                            aria-pressed={item.def.showOnGraph}
                            aria-label={item.def.showOnGraph ? `Hide ${item.label} on map` : `Show ${item.label} on map`}
                            title={item.def.showOnGraph ? 'Shown on map (click to hide)' : 'Hidden on map (click to show on map)'}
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
                            <span title="Shown on map" aria-label="Shown on map" className="inline-flex shrink-0 items-center text-muted-foreground/75">
                              <Eye className="h-3.5 w-3.5" />
                            </span>
                          )
                        )
                      ) : null}
                    </dt>
                    <dd className="mt-0.5 truncate font-medium" title={String(item.value)}>
                      {item.editType === 'boolean' ? (
                        item.value ? 'Yes' : 'No'
                      ) : (item.def === null || item.def.fieldType === 'url') &&
                        typeof item.value === 'string' &&
                        /^https?:\/\//i.test(item.value) ? (
                        <a href={item.value} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2">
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
