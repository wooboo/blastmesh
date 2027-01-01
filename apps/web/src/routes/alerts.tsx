import { useEffect, useState } from 'react'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { ChevronDown, Copy, Pencil, Plus, Send, Smartphone, Trash2 } from 'lucide-react'
import { NtfySounds } from '@/components/ntfy-sounds'
import { TelegramJoin, TelegramSetup } from '@/components/telegram-setup'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ntfyAppLink } from '@/domain/ntfy-link'
import type { SaveAlertRecipientInput } from '@/domain/schema'
import {
  ALERT_SEVERITIES,
  compareSeverity,
  SEVERITY_LABELS,
  type AlertSeverity,
} from '@/domain/severity'
import type { AlertsOverview } from '@/server/alerts/engine'
import {
  deleteAlertRecipientFn,
  getAlertsOverviewFn,
  getSessionInfoFn,
  saveAlertRecipientFn,
  sendTestNotificationFn,
} from '@/server/functions'

export const Route = createFileRoute('/alerts')({
  // Kept so the graph picked in the header survives a visit to this page.
  validateSearch: (search: Record<string, unknown>): { graph?: string } =>
    typeof search.graph === 'string' ? { graph: search.graph } : {},
  loader: async () => {
    const [overview, session] = await Promise.all([
      getAlertsOverviewFn(),
      getSessionInfoFn(),
    ])
    return { overview, session }
  },
  pendingComponent: () => (
    <div className="mx-auto w-full max-w-6xl space-y-3 p-4 md:p-6">
      <Skeleton className="h-9 w-48" />
      <Skeleton className="h-28 w-full rounded-xl" />
      <Skeleton className="h-28 w-full rounded-xl" />
    </div>
  ),
  component: AlertsPage,
})

type AlertMember = AlertsOverview['waiting'][number]
type Recipient = NonNullable<AlertsOverview['recipients']>[number]
type Notification = AlertsOverview['notifications'][number]

const CHANNEL_LABELS = {
  ntfy: 'ntfy',
  email: 'Email',
  telegram: 'Telegram',
} as const
const ENGINE_LABELS = {
  ok: 'Watching',
  starting: 'Starting',
  stalled: 'Stalled: no alerts are being sent',
  disabled: 'Switched off by ALERTS_ENABLED',
  unknown: 'Status unknown',
} as const

function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso))
}

/** Server and browser can be in different time zones, so local time appears after hydration. */
function LocalTime({ iso }: { readonly iso: string }) {
  const [text, setText] = useState(`${iso.slice(0, 16).replace('T', ' ')} UTC`)
  useEffect(() => setText(formatDateTime(iso)), [iso])
  return <time dateTime={iso}>{text}</time>
}

function describeMember(m: AlertMember): string {
  if (m.recoveringSince) return 'looks healthy again, confirming'
  if (m.suppressedBy) return `explained by ${m.suppressedBy}`
  if (m.phase === 'pending') return 'in the grace period'
  return m.root ? 'root cause' : 'down, linked to the cause'
}

const SEVERITY_CLASSES: Readonly<Record<AlertSeverity, string>> = {
  critical: 'border-transparent bg-red-600 text-white',
  warning: 'border-transparent bg-amber-400 text-black',
  info: 'border-transparent bg-sky-600 text-white',
}

function SeverityBadge({ severity }: { readonly severity: AlertSeverity }) {
  return <Badge className={SEVERITY_CLASSES[severity]}>{SEVERITY_LABELS[severity]}</Badge>
}

function MemberRow({ member }: { readonly member: AlertMember }) {
  return (
    <li className="space-y-0.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <SeverityBadge severity={member.severity} />
        <span className="text-sm font-medium">{member.name}</span>
        <Badge variant="outline">
          {describeMember(member)}
        </Badge>
      </div>
      <p className="break-words text-xs text-muted-foreground">
        {member.reason} · since <LocalTime iso={member.since} />
      </p>
    </li>
  )
}

function sortMembers(members: ReadonlyArray<AlertMember>) {
  const rank = (m: AlertMember) => (m.root ? 0 : m.suppressedBy === null ? 1 : 2)
  return [...members].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareSeverity(a.severity, b.severity) ||
      a.name.localeCompare(b.name),
  )
}

function Deliveries({ items }: { readonly items: Notification['deliveries'] }) {
  if (items.length === 0) {
    return <p className="text-xs text-amber-600 dark:text-amber-400">Not sent: no channel was set up.</p>
  }
  return (
    <ul className="space-y-0.5 text-xs text-muted-foreground">
      {items.map((d) => (
        <li key={d.channel}>
          {CHANNEL_LABELS[d.channel]}:{' '}
          {d.status === 'sent' && d.deliveredAt ? (
            <>
              delivered <LocalTime iso={d.deliveredAt} />
            </>
          ) : d.status === 'failed' ? (
            `failed (${d.lastError ?? 'unknown error'})`
          ) : d.lastError === null ? (
            'sending'
          ) : (
            `retrying after ${d.attempts} ${d.attempts === 1 ? 'attempt' : 'attempts'} (${d.lastError})`
          )}
        </li>
      ))}
    </ul>
  )
}

/** Older notifications are one click away, so a phone reaches the settings below quickly. */
const RECENT_COUNT = 5

const EMPTY_RECIPIENT: SaveAlertRecipientInput = {
  id: null,
  name: '',
  groups: [],
  enabled: true,
  ntfyTopic: null,
  email: null,
  telegramChatId: null,
}

function RecipientDialog({
  initial,
  telegramReady,
  onClose,
  onSaved,
}: {
  readonly initial: SaveAlertRecipientInput
  readonly telegramReady: boolean
  readonly onClose: () => void
  readonly onSaved: () => Promise<void>
}) {
  const [name, setName] = useState(initial.name)
  const [groups, setGroups] = useState(initial.groups.join(', '))
  const [enabled, setEnabled] = useState(initial.enabled)
  const [ntfyTopic, setNtfyTopic] = useState(initial.ntfyTopic ?? '')
  const [email, setEmail] = useState(initial.email ?? '')
  const [telegramChatId, setTelegramChatId] = useState(initial.telegramChatId ?? '')
  const [telegramChat, setTelegramChat] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await saveAlertRecipientFn({
        data: {
          id: initial.id,
          name,
          groups: groups.split(','),
          enabled,
          ntfyTopic,
          email,
          telegramChatId,
        },
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save the recipient.')
    } finally {
      setBusy(false)
    }
  }

  const fields = [
    { id: 'rcp-name', label: 'Name', value: name, set: setName, hint: '' },
    {
      id: 'rcp-groups',
      label: 'Owner groups',
      value: groups,
      set: setGroups,
      hint: 'Comma-separated. Must match the owner group of the components.',
    },
    {
      id: 'rcp-ntfy',
      label: 'ntfy topic',
      value: ntfyTopic,
      set: setNtfyTopic,
      hint: 'Anyone who knows the topic can read it, so pick a long random one.',
    },
    { id: 'rcp-email', label: 'Email address', value: email, set: setEmail, hint: '' },
    {
      id: 'rcp-telegram',
      label: 'Telegram chat ID',
      value: telegramChatId,
      set: setTelegramChatId,
      hint: telegramReady
        ? 'Make a join link to fill this in. The recipient has to open it once.'
        : 'Telegram is not set up yet. See "Set up Telegram" on this page.',
    },
  ]

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{initial.id ? 'Edit recipient' : 'Add recipient'}</DialogTitle>
          <DialogDescription>
            Gets alerts about the components its groups own.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          {fields.map((f) => (
            <div key={f.id} className="space-y-1">
              <Label htmlFor={f.id}>{f.label}</Label>
              <Input
                id={f.id}
                value={f.value}
                autoComplete="off"
                onChange={(e) => f.set(e.target.value)}
              />
              {f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}
            </div>
          ))}
          {telegramReady && (
            <TelegramJoin
              onConnected={(chat) => {
                setTelegramChatId(chat.chatId)
                setTelegramChat(chat.chatName)
              }}
            />
          )}
          {telegramChat && (
            <p role="status" className="text-xs">
              Connected to {telegramChat}. Press Save to keep it.
            </p>
          )}
          <div className="flex items-center justify-between">
            <Label htmlFor="rcp-enabled">Receives alerts</Label>
            <Switch id="rcp-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function NtfySubscribe({
  server,
  topic,
}: {
  readonly server: string | null
  readonly topic: string
}) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)

  async function copy() {
    try {
      await navigator.clipboard.writeText(topic)
      setCopied('yes')
    } catch {
      setCopied('failed')
    }
  }

  return (
    <div className="space-y-1.5">
      <div>ntfy topic: {topic}</div>
      <div className="flex flex-wrap gap-1">
        {server && (
          <Button size="sm" variant="outline" asChild>
            <a href={ntfyAppLink(server, topic, 'BlastMesh')}>
              <Smartphone className="h-3.5 w-3.5" />
              Open in the ntfy app
            </a>
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="h-3.5 w-3.5" />
          Copy topic
        </Button>
        {server && (
          <Button size="sm" variant="ghost" asChild>
            <a href={`${server}${topic}`} target="_blank" rel="noreferrer">
              Open in the browser
            </a>
          </Button>
        )}
      </div>
      <p role="status" className="break-normal">
        {copied === 'yes'
          ? 'Copied. In the ntfy app, add a subscription and paste the topic.'
          : copied === 'failed'
            ? 'Could not copy. Select the topic above and copy it by hand.'
            : 'On an Android phone the first button subscribes in the app. On an iPhone, copy the topic and add it in the app.'}
      </p>
    </div>
  )
}

function RecipientRow({
  recipient,
  ntfyServer,
  onEdit,
  onChanged,
}: {
  readonly recipient: Recipient
  readonly ntfyServer: string | null
  readonly onEdit: () => void
  readonly onChanged: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<Notification['deliveries'] | null>(null)
  const { addresses } = recipient

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      await action()
      await onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="space-y-1.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{recipient.name}</span>
          {recipient.isDefault && <Badge variant="outline">default</Badge>}
          {!recipient.enabled && <Badge variant="outline">off</Badge>}
        </div>
        <div className="flex gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !recipient.enabled || recipient.channels.length === 0}
              >
                <Send className="h-3.5 w-3.5" />
                Send test
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {ALERT_SEVERITIES.map((severity) => (
                <DropdownMenuItem
                  key={severity}
                  onSelect={() =>
                    void run(async () => {
                      const sent = await sendTestNotificationFn({
                        data: { recipientId: recipient.id, severity },
                      })
                      setResult(sent.deliveries)
                    })
                  }
                >
                  {SEVERITY_LABELS[severity]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {!recipient.isDefault && (
            <>
              <Button size="sm" variant="ghost" onClick={onEdit} aria-label={`Edit ${recipient.name}`}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`Delete ${recipient.name}`}
                onClick={() => {
                  if (!window.confirm(`Delete recipient "${recipient.name}"?`)) return
                  void run(async () => {
                    await deleteAlertRecipientFn({ data: { recipientId: recipient.id } })
                  })
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {recipient.groups.length > 0 ? `Owns ${recipient.groups.join(', ')}` : 'No owner groups'}
        {recipient.isDefault && ', plus everything no other recipient covers'}
      </p>
      <ul className="space-y-0.5 break-all text-xs text-muted-foreground">
        {addresses.ntfy && (
          <li>
            <NtfySubscribe server={ntfyServer} topic={addresses.ntfy} />
          </li>
        )}
        {addresses.email && <li>Email: {addresses.email}</li>}
        {addresses.telegram && <li>Telegram chat: {addresses.telegram}</li>}
      </ul>
      {recipient.channels.length === 0 && (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          Cannot be reached: no address on a channel that is ready.
        </p>
      )}
      {result && <Deliveries items={result} />}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </li>
  )
}

function AlertsPage() {
  const { overview, session } = Route.useLoaderData()
  const router = useRouter()
  const [editing, setEditing] = useState<SaveAlertRecipientInput | null>(null)
  const [showAll, setShowAll] = useState(false)
  const refresh = () => router.invalidate()
  const { engine, incidents, waiting, channels, recipients, notifications } = overview
  const ntfyReady = channels.some((c) => c.id === 'ntfy' && c.state === 'ready')
  const telegramReady = channels.some((c) => c.id === 'telegram' && c.state === 'ready')

  return (
    <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Alerts</h1>
        <p
          className={
            engine.status === 'stalled' || engine.status === 'unknown'
              ? 'text-sm text-destructive'
              : 'text-sm text-muted-foreground'
          }
        >
          {ENGINE_LABELS[engine.status]}
          {engine.lastEvaluatedAt && (
            <>
              {' · last check '}
              <LocalTime iso={engine.lastEvaluatedAt} />
            </>
          )}
        </p>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Open incidents</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {incidents.length === 0 && waiting.length === 0 && (
                <p className="text-sm text-muted-foreground">Nothing is down.</p>
              )}
              {incidents.map((incident) => (
                <section key={incident.id} className="rounded-lg border px-3.5 py-2">
                  <h2 className="pt-1 text-xs text-muted-foreground">
                    Started <LocalTime iso={incident.startedAt} />
                  </h2>
                  <ul className="divide-y">
                    {sortMembers(incident.members).map((m) => (
                      <MemberRow key={m.key} member={m} />
                    ))}
                  </ul>
                </section>
              ))}
              {waiting.length > 0 && (
                <section>
                  <h2 className="text-xs text-muted-foreground">Down, no alert sent</h2>
                  <ul className="divide-y">
                    {sortMembers(waiting).map((m) => (
                      <MemberRow key={m.key} member={m} />
                    ))}
                  </ul>
                </section>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Recent notifications</CardTitle>
            </CardHeader>
            <CardContent>
              {notifications.length === 0 && (
                <p className="text-sm text-muted-foreground">Nothing has been sent yet.</p>
              )}
              <ul className="divide-y">
                {(showAll ? notifications : notifications.slice(0, RECENT_COUNT)).map((n) => (
                  <li key={n.id} className="space-y-1 py-3">
                    <div className="text-sm font-medium">{n.title}</div>
                    <div className="text-xs text-muted-foreground">
                      <LocalTime iso={n.createdAt} />
                      {n.recipientName && ` · to ${n.recipientName}`}
                    </div>
                    <pre className="whitespace-pre-wrap break-words font-sans text-xs">{n.body}</pre>
                    <Deliveries items={n.deliveries} />
                  </li>
                ))}
              </ul>
              {!showAll && notifications.length > RECENT_COUNT && (
                <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>
                  Show {notifications.length - RECENT_COUNT} older
                </Button>
              )}
            </CardContent>
          </Card>
        </div>

        <aside aria-label="Alert settings" className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Channels</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className="space-y-1.5 text-sm">
                {channels.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-2">
                    <span className="w-20 font-medium">{CHANNEL_LABELS[c.id]}</span>
                    <Badge variant={c.state === 'incomplete' ? 'destructive' : 'outline'}>
                      {c.state === 'off' ? 'not set up' : c.state}
                    </Badge>
                    {c.missing.length > 0 && (
                      <span className="text-xs text-muted-foreground">
                        missing or invalid: {c.missing.join(', ')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          {session.user?.role === 'admin' && recipients && (
            <Card>
              <CardHeader className="flex flex-row items-center justify-between">
                <CardTitle className="text-base">Recipients</CardTitle>
                <Button size="sm" variant="outline" onClick={() => setEditing(EMPTY_RECIPIENT)}>
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </Button>
              </CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {recipients.map((r) => (
                    <RecipientRow
                      key={r.id}
                      recipient={r}
                      ntfyServer={overview.ntfyServer}
                      onChanged={refresh}
                      onEdit={() =>
                        setEditing({
                          id: r.id,
                          name: r.name,
                          groups: r.groups,
                          enabled: r.enabled,
                          ntfyTopic: r.addresses.ntfy,
                          email: r.addresses.email,
                          telegramChatId: r.addresses.telegram,
                        })
                      }
                    />
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {ntfyReady && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Set up ntfy sounds</CardTitle>
              </CardHeader>
              <CardContent>
                <NtfySounds />
              </CardContent>
            </Card>
          )}

          {session.user?.role === 'admin' && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Set up Telegram</CardTitle>
              </CardHeader>
              <CardContent>
                <TelegramSetup ready={telegramReady} />
              </CardContent>
            </Card>
          )}
        </aside>
      </div>

      {editing && (
        <RecipientDialog
          initial={editing}
          telegramReady={telegramReady}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
    </div>
  )
}
