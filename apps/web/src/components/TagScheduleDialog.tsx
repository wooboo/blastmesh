import { useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { BellRing, CalendarClock, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import type {
  ComponentItem,
  CustomFieldDef,
  TagItem,
  TagScheduleItem,
} from '@/domain/schema'
import { formatMinutesCompact } from '@/domain/tag-schedules'
import { createTagScheduleFn, updateTagScheduleFn } from '@/server/functions'

function toLocalDateTimeInput(iso: string): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromLocalDateTimeInput(value: string): string | null {
  if (!value) return null
  const d = new Date(value)
  if (!Number.isFinite(d.getTime())) return null
  return d.toISOString()
}

interface TagScheduleDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly components: ReadonlyArray<ComponentItem>
  readonly tags: ReadonlyArray<TagItem>
  readonly customFields: ReadonlyArray<CustomFieldDef>
  /** When set, locks component selection to this component */
  readonly fixedComponentId?: string | null
  /** When set, edits this existing schedule */
  readonly editingSchedule?: TagScheduleItem | null
  readonly onSaved: () => Promise<void>
}

export function TagScheduleDialog({
  open,
  onOpenChange,
  components,
  tags,
  customFields,
  fixedComponentId = null,
  editingSchedule = null,
  onSaved,
}: TagScheduleDialogProps) {
  const manualNodeTags = useMemo(
    () => tags.filter((t) => t.scope === 'node' && t.computedRule === null),
    [tags],
  )
  const sortedComponents = useMemo(
    () => [...components].sort((a, b) => a.name.localeCompare(b.name)),
    [components],
  )

  const defaultTagId = useMemo(() => {
    const preferred =
      manualNodeTags.find((t) =>
        /downtime|maintenance|window|freeze/.test(t.slug),
      ) ?? manualNodeTags[0]
    return preferred?.id ?? ''
  }, [manualNodeTags])

  const [componentId, setComponentId] = useState('')
  const [tagId, setTagId] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [startsAtLocal, setStartsAtLocal] = useState('')
  const [endsAtLocal, setEndsAtLocal] = useState('')
  const [externalRef, setExternalRef] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    if (editingSchedule) {
      setComponentId(editingSchedule.componentId)
      setTagId(editingSchedule.tagId)
      setTitle(editingSchedule.title)
      setDescription(editingSchedule.description)
      setStartsAtLocal(toLocalDateTimeInput(editingSchedule.startsAt))
      setEndsAtLocal(toLocalDateTimeInput(editingSchedule.endsAt))
      setExternalRef(editingSchedule.externalRef ?? '')
    } else {
      const now = Date.now()
      const start = new Date(now + 60 * 60 * 1000)
      start.setSeconds(0, 0)
      const end = new Date(start.getTime() + 2 * 60 * 60 * 1000)
      setComponentId(fixedComponentId ?? sortedComponents[0]?.id ?? '')
      setTagId(defaultTagId)
      setTitle('')
      setDescription('')
      setStartsAtLocal(toLocalDateTimeInput(start.toISOString()))
      setEndsAtLocal(toLocalDateTimeInput(end.toISOString()))
      setExternalRef('')
    }
  }, [open, editingSchedule, fixedComponentId, sortedComponents, defaultTagId])

  const selectedTag = useMemo(
    () => manualNodeTags.find((t) => t.id === tagId) ?? null,
    [manualNodeTags, tagId],
  )

  // Show which time-to-tag reminder rules in Settings match this tag
  const matchingReminderRules = useMemo(() => {
    if (!selectedTag) return []
    const rules: Array<{
      readonly id: string
      readonly name: string
      readonly color: string | null
      readonly leadTimeMinutes: number
      readonly kind: 'tag' | 'field'
    }> = []

    for (const t of tags) {
      const r = t.computedRule
      if (!r || r.source.kind !== 'scheduled_tag') continue
      if (r.source.key && r.source.key !== selectedTag.slug) continue
      rules.push({
        id: t.id,
        name: t.name,
        color: t.color,
        leadTimeMinutes: r.source.leadTimeMinutes ?? 0,
        kind: 'tag',
      })
    }
    for (const f of customFields) {
      const r = f.computedRule
      if (!r || r.source.kind !== 'scheduled_tag') continue
      if (r.source.key && r.source.key !== selectedTag.slug) continue
      rules.push({
        id: f.id,
        name: f.label,
        color: null,
        leadTimeMinutes: r.source.leadTimeMinutes ?? 0,
        kind: 'field',
      })
    }
    return rules
  }, [selectedTag, tags, customFields])

  function applyDurationMinutes(minutes: number) {
    const startIso = fromLocalDateTimeInput(startsAtLocal)
    const baseMs = startIso ? Date.parse(startIso) : Date.now()
    const nextEnd = new Date(baseMs + minutes * 60_000)
    setEndsAtLocal(toLocalDateTimeInput(nextEnd.toISOString()))
  }

  function applyStartOffsetMinutes(offsetMinutes: number) {
    const start = new Date(Date.now() + offsetMinutes * 60_000)
    start.setSeconds(0, 0)
    const currentStartMs = Date.parse(fromLocalDateTimeInput(startsAtLocal) ?? '')
    const currentEndMs = Date.parse(fromLocalDateTimeInput(endsAtLocal) ?? '')
    const durationMs =
      Number.isFinite(currentStartMs) &&
      Number.isFinite(currentEndMs) &&
      currentEndMs > currentStartMs
        ? currentEndMs - currentStartMs
        : 2 * 60 * 60 * 1000
    setStartsAtLocal(toLocalDateTimeInput(start.toISOString()))
    setEndsAtLocal(
      toLocalDateTimeInput(new Date(start.getTime() + durationMs).toISOString()),
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const startsIso = fromLocalDateTimeInput(startsAtLocal)
    const endsIso = fromLocalDateTimeInput(endsAtLocal)
    if (!startsIso || !endsIso) {
      setError('Please pick valid start and end timestamps.')
      return
    }
    if (Date.parse(endsIso) <= Date.parse(startsIso)) {
      setError('End time must be after start time.')
      return
    }
    if (!componentId || !tagId) {
      setError('Select both a component and a node tag.')
      return
    }

    setBusy(true)
    setError(null)
    try {
      if (editingSchedule) {
        await updateTagScheduleFn({
          data: {
            id: editingSchedule.id,
            tagId,
            title,
            description,
            startsAt: startsIso,
            endsAt: endsIso,
            externalRef: externalRef.trim() || null,
          },
        })
      } else {
        await createTagScheduleFn({
          data: {
            componentId,
            tagId,
            title,
            description,
            startsAt: startsIso,
            endsAt: endsIso,
            externalRef: externalRef.trim() || null,
          },
        })
      }
      onOpenChange(false)
      await onSaved()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to save tag schedule.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4" />
            {editingSchedule ? 'Edit Scheduled Tag' : 'Schedule Tag Window'}
          </DialogTitle>
          <DialogDescription>
            Automatically apply any node tag between start and end times.
            Computed time-to-tag rules can raise early warnings before it starts.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {!fixedComponentId && !editingSchedule && (
            <div className="space-y-1.5">
              <Label htmlFor="sched-component">Component</Label>
              <Select value={componentId} onValueChange={setComponentId}>
                <SelectTrigger id="sched-component">
                  <SelectValue placeholder="Choose a component..." />
                </SelectTrigger>
                <SelectContent>
                  {sortedComponents.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({c.team})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="sched-tag">Node Tag to apply during window</Label>
            <Select value={tagId} onValueChange={setTagId}>
              <SelectTrigger id="sched-tag">
                <SelectValue placeholder="Choose a node tag..." />
              </SelectTrigger>
              <SelectContent>
                {manualNodeTags.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    <span className="inline-flex items-center gap-2">
                      {t.color && (
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: t.color }}
                        />
                      )}
                      <span>{t.name}</span>
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {t.slug}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="sched-title">Title</Label>
            <Input
              id="sched-title"
              required
              placeholder="e.g. NAS kernel upgrade / DB maintenance"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sched-start">Starts at</Label>
              <Input
                id="sched-start"
                type="datetime-local"
                required
                value={startsAtLocal}
                onChange={(e) => setStartsAtLocal(e.target.value)}
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {[
                  { label: 'Now', mins: 0 },
                  { label: '+15m', mins: 15 },
                  { label: '+1h', mins: 60 },
                  { label: '+4h', mins: 240 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyStartOffsetMinutes(preset.mins)}
                    className="rounded border bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sched-end">Ends at</Label>
              <Input
                id="sched-end"
                type="datetime-local"
                required
                value={endsAtLocal}
                onChange={(e) => setEndsAtLocal(e.target.value)}
              />
              <div className="flex flex-wrap gap-1 pt-0.5">
                {[
                  { label: '30m', mins: 30 },
                  { label: '1h', mins: 60 },
                  { label: '2h', mins: 120 },
                  { label: '4h', mins: 240 },
                  { label: '1d', mins: 1440 },
                ].map((dur) => (
                  <button
                    key={dur.label}
                    type="button"
                    onClick={() => applyDurationMinutes(dur.mins)}
                    className="rounded border bg-muted/50 px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    +{dur.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="sched-desc">Notes / Impact (optional)</Label>
            <Input
              id="sched-desc"
              placeholder="What degrades or restarts during this window?"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="sched-ref">External ticket / CR (optional)</Label>
            <Input
              id="sched-ref"
              placeholder="e.g. CHG-2026-0412"
              value={externalRef}
              onChange={(e) => setExternalRef(e.target.value)}
            />
          </div>

          {/* Reminder rules preview */}
          <div className="rounded-lg border bg-muted/30 p-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-muted-foreground">
                <BellRing className="h-3.5 w-3.5" />
                Time-to-tag reminder rules
              </span>
              <Link
                to="/settings"
                onClick={() => onOpenChange(false)}
                className="text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Configure in Settings
              </Link>
            </div>
            {matchingReminderRules.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {matchingReminderRules.map((r) => (
                  <span
                    key={r.id}
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium"
                    style={{
                      color: r.color ?? 'var(--foreground)',
                      borderColor: r.color ?? 'var(--border)',
                      backgroundColor: r.color
                        ? `color-mix(in oklch, ${r.color} 12%, transparent)`
                        : 'var(--background)',
                    }}
                  >
                    <Sparkles className="h-2.5 w-2.5" />
                    {r.name} ·{' '}
                    {r.leadTimeMinutes > 0
                      ? `${formatMinutesCompact(r.leadTimeMinutes)} before`
                      : 'while active'}
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-muted-foreground">
                No computed reminder rules match{' '}
                <code className="font-mono">{selectedTag?.slug ?? 'this tag'}</code>{' '}
                yet. Add one in Settings → Computed Tag Rules using source{' '}
                <em>Scheduled tag (time before start)</em>.
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || manualNodeTags.length === 0}>
              {editingSchedule ? 'Update Schedule' : 'Save Schedule'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
