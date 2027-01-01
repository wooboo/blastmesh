import { useEffect, useState, type ReactNode } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DEFAULT_RETENTION,
  estimateSizes,
  findRetentionProblem,
  formatStep,
  listShortened,
  STEP_OPTIONS,
  type HistoryRetention,
  type HistoryUsage,
  type RetentionTier,
} from '@/domain/retention'
import { getRetentionFn, saveRetentionFn } from '@/server/functions'

const GROUP_TITLE = 'border-b pt-2 pb-1.5 text-xs font-semibold text-muted-foreground'

function formatSize(bytes: number): string {
  const mb = bytes / 1_000_000
  return mb < 0.1 ? '<0.1 MB' : `${mb < 10 ? mb.toFixed(1) : Math.round(mb).toLocaleString('en')} MB`
}

function DaysInput({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: string
  readonly value: number
  readonly disabled: boolean
  readonly onChange: (days: number) => void
}) {
  return (
    <span className="flex items-center gap-2">
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        aria-label={label}
        value={Number.isNaN(value) ? '' : value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.valueAsNumber)}
        className="h-9 w-20 tabular-nums"
      />
      days
    </span>
  )
}

function Row({
  title,
  size,
  children,
  action,
}: {
  readonly title: ReactNode
  /** Null when it is stored with something else. */
  readonly size: number | null
  readonly children: ReactNode
  readonly action?: ReactNode
}) {
  return (
    <li className="grid grid-cols-[8.5rem_minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_8.5rem_5.5rem_2.25rem]">
      <div className="col-span-3 sm:col-span-1">{title}</div>
      {children}
      <span className="text-right text-muted-foreground tabular-nums">
        {size === null ? 'included' : Number.isFinite(size) ? `≈ ${formatSize(size)}` : '–'}
      </span>
      {action}
    </li>
  )
}

/** How long the history is kept and how it is averaged. */
export function RetentionCard({ editable }: { readonly editable: boolean }) {
  const [saved, setSaved] = useState<{
    readonly retention: HistoryRetention
    readonly usage: HistoryUsage
  } | null>(null)
  const [draft, setDraft] = useState<HistoryRetention>(DEFAULT_RETENTION)
  const [busy, setBusy] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    try {
      const next = await getRetentionFn()
      setSaved(next)
      setDraft(next.retention)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load the history settings.')
    }
  }
  useEffect(() => {
    void load()
  }, [])

  function change(patch: Partial<HistoryRetention>) {
    setDraft((prev) => ({ ...prev, ...patch }))
    setIsConfirming(false)
    setError(null)
  }
  function changeTier(index: number, patch: Partial<RetentionTier>) {
    change({ tiers: draft.tiers.map((t, i) => (i === index ? { ...t, ...patch } : t)) })
  }

  const last = draft.tiers.at(-1)
  const nextStep = STEP_OPTIONS.find(
    (s) => !last || (s > last.stepMinutes && s % last.stepMinutes === 0),
  )
  function addTier() {
    if (nextStep === undefined) return
    const keepDays = (last?.keepDays ?? draft.checksDays) * 2
    change({ tiers: [...draft.tiers, { stepMinutes: nextStep, keepDays }] })
  }

  const problem = findRetentionProblem(draft)
  const isChanged = saved !== null && JSON.stringify(draft) !== JSON.stringify(saved.retention)
  const shortened = saved && isChanged && !problem ? listShortened(saved.retention, draft) : []

  async function save() {
    if (shortened.length > 0 && !isConfirming) {
      setIsConfirming(true)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await saveRetentionFn({ data: draft })
      await load()
      setIsConfirming(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the history settings.')
    } finally {
      setBusy(false)
    }
  }

  if (!saved) {
    return error ? (
      <p className="text-sm text-destructive">{error}</p>
    ) : (
      <Skeleton className="h-64 rounded-xl" />
    )
  }
  const sizes = estimateSizes(draft, saved.usage)
  const disabled = !editable || busy

  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-base">How long to keep it</CardTitle>
        <p className="text-xs text-muted-foreground">
          The database takes {formatSize(saved.usage.usedBytes)} now. With these settings its history
          grows to about {Number.isFinite(sizes.total) ? formatSize(sizes.total) : '–'}.
        </p>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <h3 className={GROUP_TITLE}>Measurements, such as latency</h3>
        <ul className="divide-y">
          <Row
            size={sizes.checks}
            title={<div className="font-medium">Every measurement</div>}
          >
            <DaysInput
              label="Days to keep every measurement"
              value={draft.checksDays}
              disabled={disabled}
              onChange={(checksDays) => change({ checksDays })}
            />
          </Row>
          {draft.tiers.map((tier, i) => (
            <Row
              key={i}
              size={sizes.tiers[i]!}
              title={
                <div className="flex items-center gap-2">
                  <span className="font-medium">Average of</span>
                  <Select
                    value={String(tier.stepMinutes)}
                    disabled={disabled}
                    onValueChange={(v) => changeTier(i, { stepMinutes: Number(v) })}
                  >
                    <SelectTrigger className="h-9 w-32" aria-label={`Period of average ${i + 1}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STEP_OPTIONS.map((s) => (
                        <SelectItem key={s} value={String(s)}>
                          {formatStep(s)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              }
              action={
                editable && draft.tiers.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={busy}
                    aria-label={`Remove the average of ${formatStep(tier.stepMinutes)}`}
                    onClick={() => change({ tiers: draft.tiers.filter((_, j) => j !== i) })}
                    className="justify-self-end"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                ) : undefined
              }
            >
              <DaysInput
                label={`Days to keep averages of ${formatStep(tier.stepMinutes)}`}
                value={tier.keepDays}
                disabled={disabled}
                onChange={(keepDays) => changeTier(i, { keepDays })}
              />
            </Row>
          ))}
        </ul>
        {editable && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || nextStep === undefined}
            onClick={addTier}
          >
            <Plus className="h-3.5 w-3.5" />
            Add average
          </Button>
        )}

        <h3 className={GROUP_TITLE}>Tags and properties</h3>
        <ul className="divide-y">
          <Row
            size={sizes.statuses === 0 ? null : sizes.statuses}
            title={
              <>
                <div className="font-medium">Status of every check</div>
                <div className="text-xs text-muted-foreground">After that, only its changes</div>
              </>
            }
          >
            <DaysInput
              label="Days to keep the status of every check"
              value={draft.statusesDays}
              disabled={disabled}
              onChange={(statusesDays) => change({ statusesDays })}
            />
          </Row>
          <Row
            size={sizes.changes}
            title={
              <>
                <div className="font-medium">Changes</div>
                <div className="text-xs text-muted-foreground">With their exact time</div>
              </>
            }
          >
            <DaysInput
              label="Days to keep changes"
              value={draft.changesDays}
              disabled={disabled}
              onChange={(changesDays) => change({ changesDays })}
            />
          </Row>
        </ul>

        {(problem ?? error) && (
          <p role="alert" className="text-sm text-destructive">
            {problem ?? error}
          </p>
        )}
        {isConfirming && (
          <p role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2">
            This deletes {shortened.join(', ')}. It cannot be undone.
          </p>
        )}
        {editable ? (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {isChanged && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => change(saved.retention)}
              >
                Cancel
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant={isConfirming ? 'destructive' : 'default'}
              disabled={busy || !isChanged || problem !== null}
              onClick={() => void save()}
            >
              {isConfirming ? 'Delete and save' : 'Save'}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Only admins can change this.</p>
        )}
      </CardContent>
    </Card>
  )
}
