import { Effect } from 'effect'
import { getDb, type AppDatabase } from '@/db/client'
import { DEFAULT_DOWN_TAGS } from '@/domain/alert-tags'
import {
  DEFAULT_ALERT_TIMING,
  evaluateAlerts,
  type AlertState,
  type AlertTiming,
} from '@/domain/alerts'
import {
  DEFAULT_RECIPIENT_ID,
  routeAlerts,
  type AlertRecipient,
} from '@/domain/alert-routing'
import type { SaveAlertRecipientInput } from '@/domain/schema'
import {
  compareSeverity,
  maxSeverity,
  SEVERITY_LABELS,
  type AlertSeverity,
} from '@/domain/severity'
import { publishMeshEvent } from '../realtime'
import { appRuntime } from '../runtime'
import { BlastMeshService } from '../service'
import {
  ALERT_CHANNELS,
  DeliveryError,
  isValidAddress,
  loadAlertChannels,
  type AlertAddresses,
  type AlertChannel,
  type AlertChannelId,
  type AlertChannelSet,
} from './channels'
import {
  commitEvaluation,
  createNotification,
  deleteRecipientRow,
  failDeliveriesOfOtherChannels,
  listAlertStates,
  listDueDeliveries,
  listIncidents,
  listNotifications,
  listRecipientRows,
  markDelivered,
  markFailedAttempt,
  markUndeliverable,
  pruneNotifications,
  saveRecipientRow,
} from './store'

export interface AlertConfig {
  readonly enabled: boolean
  readonly intervalMs: number
  readonly timing: AlertTiming
  readonly downTags: ReadonlyArray<string>
  readonly timeZone: string | undefined
  readonly defaultRecipient: AlertRecipient
}

export function loadAlertConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): AlertConfig {
  const seconds = (key: string, fallbackMs: number, min: number) => {
    const n = Number(env[key]?.trim() || NaN)
    return Number.isFinite(n) && n >= min ? n * 1000 : fallbackMs
  }
  const list = (key: string) =>
    env[key]?.split(',').map((s) => s.trim()).filter(Boolean) ?? []
  const tags = list('ALERT_DOWN_TAGS')
  return {
    enabled: env['ALERTS_ENABLED'] !== 'false',
    intervalMs: seconds('ALERT_INTERVAL_SECONDS', 15_000, 1),
    timing: {
      graceMs: seconds('ALERT_GRACE_SECONDS', DEFAULT_ALERT_TIMING.graceMs, 0),
      recoveryMs: seconds('ALERT_RECOVERY_SECONDS', DEFAULT_ALERT_TIMING.recoveryMs, 0),
      reminderMs: seconds('ALERT_REMINDER_SECONDS', DEFAULT_ALERT_TIMING.reminderMs, 1),
      probeStaleMs: seconds('ALERT_PROBE_STALE_SECONDS', DEFAULT_ALERT_TIMING.probeStaleMs, 1),
      updateMs: seconds('ALERT_UPDATE_SECONDS', DEFAULT_ALERT_TIMING.updateMs, 0),
    },
    downTags: tags.length > 0 ? tags : DEFAULT_DOWN_TAGS,
    timeZone: env['TZ']?.trim() || undefined,
    defaultRecipient: {
      id: DEFAULT_RECIPIENT_ID,
      name: env['ALERT_DEFAULT_NAME']?.trim() || 'Default',
      groups: list('ALERT_DEFAULT_GROUPS'),
    },
  }
}

interface EngineState {
  timer: ReturnType<typeof setInterval> | null
  startedAt: number | null
  lastSuccessAt: number | null
  lastError: string | null
  ticking: boolean
  /** Channels with a delivery run in progress. */
  readonly delivering: Set<string>
  channelSet: AlertChannelSet | null
}

const GLOBAL_KEY = '__blastmesh_alert_engine__'

// On globalThis: the boot plugin and the route handlers can live in separate bundles.
function engine(): EngineState {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_KEY] ??= {
    timer: null,
    startedAt: null,
    lastSuccessAt: null,
    lastError: null,
    ticking: false,
    delivering: new Set<string>(),
    channelSet: null,
  } satisfies EngineState
  return g[GLOBAL_KEY] as EngineState
}

function channelSet(): AlertChannelSet {
  const state = engine()
  state.channelSet ??= loadAlertChannels()
  return state.channelSet
}

const fingerprint = (states: ReadonlyArray<AlertState>) =>
  states
    .map((s) => [s.key, s.phase, s.recoveringSince, s.suppressedBy, s.incidentId, s.root].join(':'))
    .sort()
    .join('|')

export interface RecipientDetails extends AlertRecipient {
  readonly enabled: boolean
  readonly isDefault: boolean
  readonly addresses: AlertAddresses
  /** Channels that are configured and that this recipient has an address for. */
  readonly channels: ReadonlyArray<AlertChannelId>
}

/** The default recipient first, then the ones added by an admin. */
export function listRecipients(db: AppDatabase, config: AlertConfig): ReadonlyArray<RecipientDetails> {
  const { channels, defaultAddresses } = channelSet()
  const reachable = (addresses: AlertAddresses) =>
    channels.map((c) => c.id).filter((id) => addresses[id] !== null)
  return [
    {
      ...config.defaultRecipient,
      enabled: true,
      isDefault: true,
      addresses: defaultAddresses,
      channels: reachable(defaultAddresses),
    },
    ...listRecipientRows(db).map((r) => {
      const addresses = { ntfy: r.ntfyTopic, email: r.email, telegram: r.telegramChatId }
      return {
        id: r.id,
        name: r.name,
        groups: r.groups,
        enabled: r.enabled,
        isDefault: false,
        addresses,
        channels: reachable(addresses),
      }
    }),
  ]
}

async function evaluateOnce(db: AppDatabase, config: AlertConfig, nowMs: number): Promise<void> {
  const graphs = await appRuntime.runPromise(
    Effect.gen(function* () {
      const svc = yield* BlastMeshService
      yield* svc.markOverdueCheckins(nowMs)
      const all = yield* svc.listGraphs()
      return yield* Effect.all(all.map((g) => svc.getMeshSnapshot(null, g.slug)))
    }),
  )
  const previous = listAlertStates(db)
  const evaluation = evaluateAlerts({
    graphs,
    previous,
    incidents: listIncidents(db),
    nowMs,
    timing: config.timing,
    downTags: config.downTags,
  })
  // Someone who cannot be reached owns nothing, so the default recipient steps in.
  const recipients = listRecipients(db, config).filter(
    (r) => r.isDefault || (r.enabled && r.channels.length > 0),
  )
  const { incidents, messages } = routeAlerts({
    evaluation,
    recipients,
    nowMs,
    timing: config.timing,
    timeZone: config.timeZone,
  })
  const notifications = messages.map(({ recipientId, message }) => {
    const recipient = recipients.find((r) => r.id === recipientId)!
    return { recipient, message, channels: recipient.channels }
  })
  commitEvaluation(db, { states: evaluation.states, incidents, notifications }, nowMs)
  if (messages.length > 0 || fingerprint(previous) !== fingerprint(evaluation.states)) {
    publishMeshEvent({ type: 'mesh.updated', reason: 'alerts:changed' })
  }
}

async function deliverChannel(db: AppDatabase, channel: AlertChannel): Promise<void> {
  const { delivering } = engine()
  if (delivering.has(channel.id)) return
  delivering.add(channel.id)
  try {
    const recipients = new Map(listRecipients(db, loadAlertConfig()).map((r) => [r.id, r]))
    // After a failure the rest of that recipient's messages wait; others go on.
    const failing = new Set<string>()
    for (const delivery of listDueDeliveries(db, channel.id, Date.now())) {
      if (failing.has(delivery.recipientId)) continue
      const recipient = recipients.get(delivery.recipientId)
      const address = recipient?.enabled ? recipient.addresses[channel.id] : null
      if (!address) {
        markUndeliverable(db, delivery.id, `${channel.id}: the recipient has no address any more`)
        continue
      }
      const attempts = delivery.attempts + 1
      try {
        await channel.send(address, delivery)
        markDelivered(db, delivery.id, attempts, Date.now())
      } catch (err) {
        const reason = err instanceof DeliveryError ? err.message : `${channel.id}: unexpected error`
        markFailedAttempt(db, delivery, attempts, reason, Date.now())
        console.warn(`[alerts] delivery attempt ${attempts} failed: ${reason}`)
        failing.add(delivery.recipientId)
      }
    }
  } finally {
    delivering.delete(channel.id)
  }
}

/** Runs every channel on its own, so a slow or broken one cannot hold up the others. */
async function deliverDue(db: AppDatabase): Promise<void> {
  await Promise.all(channelSet().channels.map((c) => deliverChannel(db, c)))
}

async function tick(config: AlertConfig): Promise<void> {
  const state = engine()
  if (state.ticking) return
  state.ticking = true
  try {
    const db = getDb()
    await evaluateOnce(db, config, Date.now())
    state.lastSuccessAt = Date.now()
    state.lastError = null
    void deliverDue(db).catch((err) => console.error('[alerts] delivery run failed', err))
  } catch (err) {
    state.lastError = err instanceof Error ? err.message : String(err)
    console.error('[alerts] evaluation failed:', state.lastError)
  } finally {
    state.ticking = false
  }
}

/** Starts the loop once per process; called at server boot. */
export function startAlertEngine(): void {
  const state = engine()
  const config = loadAlertConfig()
  if (state.timer || !config.enabled) return
  state.startedAt = Date.now()
  const { status, channels } = channelSet()
  console.log(
    `[alerts] started, every ${config.intervalMs / 1000}s, channels: ${channels.map((c) => c.id).join(', ') || 'none'}`,
  )
  for (const s of status) {
    if (s.state === 'incomplete') {
      console.warn(`[alerts] ${s.id} is off: missing or invalid ${s.missing.join(', ')}`)
    }
  }
  const db = getDb()
  failDeliveriesOfOtherChannels(db, channels.map((c) => c.id))
  pruneNotifications(db, Date.now())
  state.timer = setInterval(() => void tick(config), config.intervalMs)
  // The HTTP server keeps the process alive; the timers must not delay a shutdown.
  state.timer.unref()
  const prune = setInterval(() => pruneNotifications(getDb(), Date.now()), 24 * 3_600_000)
  prune.unref()
  void tick(config)
}

export interface AlertEngineHealth {
  readonly status: 'ok' | 'starting' | 'stalled' | 'disabled'
  readonly lastEvaluatedAt: string | null
}

export function getAlertEngineHealth(nowMs = Date.now()): AlertEngineHealth {
  const config = loadAlertConfig()
  if (!config.enabled) return { status: 'disabled', lastEvaluatedAt: null }
  const { lastSuccessAt, startedAt } = engine()
  const limit = Math.max(120_000, config.intervalMs * 4)
  const stalled = startedAt === null || nowMs - (lastSuccessAt ?? startedAt) > limit
  return {
    status: stalled ? 'stalled' : lastSuccessAt === null ? 'starting' : 'ok',
    lastEvaluatedAt: lastSuccessAt ? new Date(lastSuccessAt).toISOString() : null,
  }
}

/** Recipients and addresses are for admins only. */
export function getAlertsOverview(isAdmin: boolean) {
  const db = getDb()
  const { status, ntfyServer } = channelSet()
  const states = listAlertStates(db)
  return {
    engine: getAlertEngineHealth(),
    channels: status,
    // The most serious first, then the oldest.
    incidents: listIncidents(db)
      .map(({ id, startedAt }) => {
        const members = states.filter((s) => s.incidentId === id)
        const causes = members.filter((s) => s.suppressedBy === null)
        const severity = maxSeverity(causes.map((s) => s.severity))
        return { id, startedAt, severity, members }
      })
      .sort((a, b) => compareSeverity(a.severity, b.severity)),
    /** Down, but still in the grace period or explained by something else. */
    waiting: states.filter((s) => s.incidentId === null),
    notifications: listNotifications(db).map(({ recipientId: _id, recipientName, ...n }) => ({
      ...n,
      recipientName: isAdmin ? recipientName : null,
    })),
    recipients: isAdmin ? listRecipients(db, loadAlertConfig()) : null,
    ntfyServer: isAdmin ? ntfyServer : null,
  }
}
export type AlertsOverview = ReturnType<typeof getAlertsOverview>

/** Checks and stores a recipient; throws with a message meant for the admin. */
export function saveRecipient(input: SaveAlertRecipientInput): string {
  const clean = (value: string | null) => value?.trim() || null
  const name = input.name.trim()
  if (!name || name.length > 80) throw new Error('Enter a name of up to 80 characters.')
  const addresses = {
    ntfy: clean(input.ntfyTopic),
    email: clean(input.email),
    telegram: clean(input.telegramChatId),
  }
  const labels = { ntfy: 'ntfy topic', email: 'email address', telegram: 'Telegram chat ID' }
  for (const channel of ALERT_CHANNELS) {
    const address = addresses[channel]
    if (address !== null && !isValidAddress(channel, address)) {
      throw new Error(`The ${labels[channel]} is not valid.`)
    }
  }
  return saveRecipientRow(
    getDb(),
    {
      id: input.id,
      name,
      groups: [...new Set(input.groups.map((g) => g.trim()).filter(Boolean))],
      enabled: input.enabled,
      ntfyTopic: addresses.ntfy,
      email: addresses.email,
      telegramChatId: addresses.telegram,
    },
    Date.now(),
  )
}

export function deleteRecipient(id: string): void {
  deleteRecipientRow(getDb(), id)
}

/** Sends a test message to one recipient now and reports how each channel went. */
export async function sendTestNotification(recipientId: string, severity: AlertSeverity) {
  const db = getDb()
  const recipient = listRecipients(db, loadAlertConfig()).find((r) => r.id === recipientId)
  if (!recipient) throw new Error('This recipient no longer exists.')
  if (!recipient.enabled) throw new Error('This recipient is switched off.')
  if (recipient.channels.length === 0) {
    throw new Error('This recipient has no address on a configured channel.')
  }
  const id = createNotification(
    db,
    'test',
    {
      recipient,
      message: {
        title: `🔔 Test: ${SEVERITY_LABELS[severity]}`,
        body: `This is a test. ${SEVERITY_LABELS[severity]} alerts sound like this one.`,
        severity,
      },
      channels: recipient.channels,
    },
    Date.now(),
  )
  await deliverDue(db)
  const { kind, deliveries } = listNotifications(db).find((n) => n.id === id)!
  return { id, kind, deliveries }
}
