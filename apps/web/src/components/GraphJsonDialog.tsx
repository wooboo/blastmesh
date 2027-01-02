import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileJson2,
  RotateCcw,
  Upload,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  buildGraphExport,
  parseAndValidateGraphJson,
} from '@/domain/graph-json'
import type { SessionUser } from '@/domain/schema'
import { importGraphFn } from '@/server/functions'
import { canManageTags } from '@/server/rbac'
import type { MeshSnapshot } from '@/server/service'

interface GraphJsonDialogProps {
  readonly snapshot: MeshSnapshot
  readonly user: SessionUser | null
  readonly onImported: () => Promise<void>
  readonly triggerLabel?: string
}

export function GraphJsonDialog({
  snapshot,
  user,
  onImported,
  triggerLabel = 'JSON',
}: GraphJsonDialogProps) {
  const [open, setOpen] = useState(false)
  const [includeEvents, setIncludeEvents] = useState(true)
  const [draft, setDraft] = useState('')
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [statusNote, setStatusNote] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const canImport = canManageTags(user)

  function buildCurrentJson(withEvents: boolean): string {
    const exported = buildGraphExport({
      tags: snapshot.tags,
      customFields: snapshot.customFields,
      components: snapshot.components,
      dependencies: snapshot.dependencies,
      events: snapshot.events,
      tagSchedules: snapshot.tagSchedules,
      includeEvents: withEvents,
    })
    return JSON.stringify(exported, null, 2)
  }

  useEffect(() => {
    if (open) {
      setDraft(buildCurrentJson(includeEvents))
      setServerError(null)
      setStatusNote(null)
    }
    // Re-initialize only when dialog opens or includeEvents toggles while open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, includeEvents])

  const validation = useMemo(() => {
    if (!draft.trim()) {
      return {
        ok: false as const,
        errors: ['Paste or upload a graph JSON document.'],
      }
    }
    return parseAndValidateGraphJson(draft)
  }, [draft])

  function handleDownload() {
    const content = draft.trim() ? `${draft.trim()}\n` : `${buildCurrentJson(includeEvents)}\n`
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `blastmesh-${snapshot.graph.slug}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(draft)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setServerError('Clipboard copy failed in this browser context.')
    }
  }

  function handleUploadClick() {
    fileInputRef.current?.click()
  }

  function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDraft(reader.result)
        setServerError(null)
        setStatusNote(`Loaded "${file.name}". Review validation below, then click Import & Update Graph.`)
      }
    }
    reader.readAsText(file)
    // Reset input so re-uploading the same filename triggers onChange
    e.target.value = ''
  }

  function handleFormat() {
    try {
      const parsed = JSON.parse(draft) as unknown
      setDraft(JSON.stringify(parsed, null, 2))
      setServerError(null)
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Cannot format invalid JSON.',
      )
    }
  }

  async function handleImport() {
    if (!validation.ok || !canImport) return
    setBusy(true)
    setServerError(null)
    setStatusNote(null)
    try {
      await importGraphFn({
        data: { graphId: snapshot.graph.id, json: draft },
      })
      await onImported()
      setOpen(false)
    } catch (err) {
      setServerError(
        err instanceof Error ? err.message : 'Failed to import graph JSON.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-9 gap-1.5 px-2.5 text-xs"
          aria-label="Export or import graph JSON"
        >
          <FileJson2 className="h-3.5 w-3.5" />
          <span>{triggerLabel}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] max-w-3xl flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileJson2 className="h-4 w-4" />
            Export / Import Graph JSON
          </DialogTitle>
          <DialogDescription>
            Export the full graph as human-readable JSON (using component and tag
            slugs), edit it here or in your editor, and import it back to update
            the graph atomically. Watched subscriptions on matching component
            slugs are preserved.
          </DialogDescription>
        </DialogHeader>

        {/* Action bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-y py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={handleDownload}
            >
              <Download className="h-3.5 w-3.5" />
              Download .json
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={handleCopy}
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              onClick={handleUploadClick}
            >
              <Upload className="h-3.5 w-3.5" />
              Load .json file
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleFileSelected}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs"
              onClick={handleFormat}
            >
              Format
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 gap-1 text-xs"
              onClick={() => {
                setDraft(buildCurrentJson(includeEvents))
                setServerError(null)
                setStatusNote(null)
              }}
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <Switch
              id="json-include-events"
              checked={includeEvents}
              onCheckedChange={setIncludeEvents}
            />
            <Label
              htmlFor="json-include-events"
              className="cursor-pointer text-xs text-muted-foreground"
            >
              Include events
            </Label>
          </div>
        </div>

        {/* JSON Editor */}
        <textarea
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setServerError(null)
          }}
          spellCheck={false}
          aria-label="Graph JSON editor"
          className="min-h-[300px] w-full flex-1 resize-y rounded-md border border-input bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />

        {/* Live validation & preview */}
        {statusNote && (
          <div className="rounded-md border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
            {statusNote}
          </div>
        )}

        {serverError && (
          <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{serverError}</span>
          </div>
        )}

        {validation.ok ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
            <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              Valid Graph JSON (v{validation.graph.version})
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant="secondary" className="text-[11px]">
                {validation.graph.components.length} components
              </Badge>
              <Badge variant="secondary" className="text-[11px]">
                {validation.graph.dependencies.length} dependencies
              </Badge>
              <Badge variant="secondary" className="text-[11px]">
                {validation.graph.tags.length} tags
              </Badge>
              <Badge variant="secondary" className="text-[11px]">
                {validation.graph.customFields.length} custom fields
              </Badge>
              <Badge variant="outline" className="text-[11px]">
                {validation.graph.events !== null
                  ? `${validation.graph.events.length} events`
                  : 'Existing events preserved'}
              </Badge>
            </div>
          </div>
        ) : (
          <div className="max-h-28 overflow-y-auto rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <div className="mb-1 flex items-center gap-1.5 font-medium">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              Validation issues ({validation.errors.length})
            </div>
            <ul className="list-disc space-y-0.5 pl-4">
              {validation.errors.slice(0, 6).map((err, idx) => (
                <li key={idx}>{err}</li>
              ))}
              {validation.errors.length > 6 && (
                <li>...and {validation.errors.length - 6} more</li>
              )}
            </ul>
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {!canImport ? (
            <p className="text-xs text-muted-foreground">
              Sign in as Admin or Component Owner to import changes.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Importing updates components that other graphs show too, and deletes those that
              only this graph has and the file leaves out.
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOpen(false)}
            >
              Close
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canImport || !validation.ok || busy}
              onClick={handleImport}
            >
              {busy ? 'Importing...' : 'Import & Update Graph'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
