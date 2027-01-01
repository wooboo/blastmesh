import { Effect } from 'effect'
import { getStore, type Store } from '@/db/client'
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
import { readJobSucceededAt, releaseRound, startRoundTx } from '../jobs'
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
  claimDelivery,
  commitEvaluation,
  createNotification,
  deleteRecipientRow,
  failDeliveriesOfOtherChannels,
  getNotification,
  listNotifications,
  listRecipientRows,
  markDelivered,
  markFailedAttempt,
  markUndeliverable,
  pruneNotifications,
  readAlertSnapshot,
  saveRecipientRow,
  type ClaimedDelivery,
} from './store'

export const ALERTS_JOB = 'alerts'
/** Cap a whole delivery attempt so multi-step transports like SMTP cannot outlive the 2 min claim. */
const ATTEMPT_TIMEOUT_MS = 90_000
const PRUNE_CHECK_MS = 3_600_000
const TEST_WAIT_MS = 45_000
const TEST_POLL_MS = 200

const CHANNEL_ENV_KEYS = [
  'NTFY_URL',
  'NTFY_TOKEN',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USERNAME',
  'SMTP_PASSWORD',
  'SMTP_ALLOW_PLAINTEXT',
  'ALERT_EMAIL_FROM',
  'ALERT_EMAIL_TO',
  'TELEGRAM_BOT_TOKEN',
  'TELEGRAM_API_URL',
  'TELEGRAM_CHAT_ID',
  'BLASTMESH_PUBLIC_URL',
  'OIDC_REDIRECT_URI',
] as const

export interface AlertConfig {
  readonly enabled: boolean
  readonly intervalMs: number
  readonly timing: AlertTiming
  readonly downTags: ReadonlyArray<string>
  readonly timeZone: string | undefined
  readonly defaultRecipient: AlertRecipient
}

export type RunService = <A, E>(
  effect: Effect.Effect<A, E, BlastMeshService>,
) => Promise<A>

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
  ticking: boolean
  /** Channels with a delivery run in progress. */
  readonly delivering: Set<string>
  /** Channels that received another delivery trigger while a run was finishing. */
  readonly rerun: Set<string>
  channelEnvKey: string | null
  channelSet: AlertChannelSet | null
}

const GLOBAL_KEY = '__blastmesh_alert_engine__'

// On globalThis: the boot plugin and the route handlers can live in separate bundles.
function engine(): EngineState {
  const g = globalThis as Record<string, unknown>
  g[GLOBAL_KEY] ??= {
    timer: null,
    startedAt: null,
    ticking: false,
    delivering: new Set<string>(),
    rerun: new Set<string>(),
    channelEnvKey: null,
    channelSet: null,
  } satisfies EngineState
  return g[GLOBAL_KEY] as EngineState
}

function channelSet(): AlertChannelSet {
  const state = engine()
  const key = CHANNEL_ENV_KEYS.map((k) => `${k}=${process.env[k] ?? ''}`).join('\0')
  if (!state.channelSet || state.channelEnvKey !== key) {
    state.channelSet = loadAlertChannels()
    state.channelEnvKey = key
  }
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
export async function listRecipients(
  store: Store,
  config: AlertConfig,
  channels: AlertChannelSet = channelSet(),
): Promise<ReadonlyArray<RecipientDetails>> {
  const { channels: active, defaultAddresses } = channels
  const reachable = (addresses: AlertAddresses) =>
    active.map((c) => c.id).filter((id) => addresses[id] !== null)
  const rows = await listRecipientRows(store)
  return [
    {
      ...config.defaultRecipient,
      enabled: true,
      isDefault: true,
      addresses: defaultAddresses,
      channels: reachable(defaultAddresses),
    },
    ...rows.map((r) => {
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

/**
 * Claims an evaluation round, evaluates all graphs, and commits if the round is still ours.
 * Returns true when this call saved a new evaluation.
 */
export async function evaluateAlertRound(
  store: Store,
  config: AlertConfig,
  runService: RunService,
  channels: AlertChannelSet = channelSet(),
): Promise<boolean> {
  const round = await store.transaction((tx) =>
    startRoundTx(tx, store, ALERTS_JOB, config.intervalMs),
  )
  if (!round) return false
  try {
    const graphs = await runService(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        yield* svc.markOverdueCheckins(round.nowMs)
        const all = yield* svc.listGraphs()
        const snapshots = yield* Effect.all(all.map((g) => svc.getMeshSnapshot(null, g.slug)))
        // A graph deleted since it was listed comes back as another one.
        return snapshots.filter((s, i) => s.graph.id === all[i]!.id)
      }),
    )
    const [{ states: previous, incidents: prevIncidents }, allRecipients] = await Promise.all([
      readAlertSnapshot(store),
      listRecipients(store, config, channels),
    ])
    const evaluation = evaluateAlerts({
      graphs,
      previous,
      incidents: prevIncidents,
      nowMs: round.nowMs,
      timing: config.timing,
      downTags: config.downTags,
    })
    // Someone who cannot be reached owns nothing, so the default recipient steps in.
    const recipients = allRecipients.filter(
      (r) => r.isDefault || (r.enabled && r.channels.length > 0),
    )
    const { incidents, messages } = routeAlerts({
      evaluation,
      recipients,
      nowMs: round.nowMs,
      timing: config.timing,
      timeZone: config.timeZone,
    })
    const notifications = messages.map(({ recipientId, message }) => {
      const recipient = recipients.find((r) => r.id === recipientId)!
      return { recipient, message, channels: recipient.channels }
    })
    const saved = await commitEvaluation(store, round, {
      states: evaluation.states,
      incidents,
      notifications,
    })
    if (saved && (messages.length > 0 || fingerprint(previous) !== fingerprint(evaluation.states))) {
      publishMeshEvent({ type: 'mesh.updated', reason: 'alerts:changed' })
    }
    return saved
  } catch (err) {
    try {
      await releaseRound(store, round)
    } catch (releaseErr) {
      console.error('[alerts] failed to release round:', releaseErr)
    }
    throw err
  }
}

async function sendWithTimeout(
  channel: AlertChannel,
  address: string,
  delivery: ClaimedDelivery,
  timeoutMs = ATTEMPT_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const send = channel.send(address, delivery)
  send.catch(() => {})
  try {
    await Promise.race([
      send,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new DeliveryError(`${channel.id}: timed out`)),
          timeoutMs,
        )
        timer.unref()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export async function deliverChannel(
  store: Store,
  channel: AlertChannel,
  channels: AlertChannelSet = channelSet(),
  config: AlertConfig = loadAlertConfig(),
): Promise<void> {
  // After a failure the rest of that recipient's messages wait for the next run; others go on.
  const failing = new Set<string>()
  for (;;) {
    const delivery = await claimDelivery(store, channel.id, failing)
    if (!delivery) return
    // Load after claiming so a recipient created while the loop runs is not treated as missing.
    const recipient = (await listRecipients(store, config, channels)).find(
      (r) => r.id === delivery.recipientId,
    )
    const address = recipient?.enabled ? recipient.addresses[channel.id] : null
    if (!address) {
      await markUndeliverable(
        store,
        delivery,
        `${channel.id}: the recipient has no address any more`,
      )
      continue
    }
    try {
      await sendWithTimeout(channel, address, delivery)
      await markDelivered(store, delivery.id)
    } catch (err) {
      const reason = err instanceof DeliveryError ? err.message : `${channel.id}: unexpected error`
      await markFailedAttempt(store, delivery, reason)
      console.warn(`[alerts] delivery attempt ${delivery.attempts} failed: ${reason}`)
      failing.add(delivery.recipientId)
    }
  }
}

/** Runs every channel on its own, so a slow or broken one cannot hold up the others. */
export async function deliverDue(
  store: Store,
  channels: AlertChannelSet = channelSet(),
  config: AlertConfig = loadAlertConfig(),
): Promise<void> {
  const { delivering, rerun } = engine()
  await Promise.all(
    channels.channels.map(async (channel) => {
      if (delivering.has(channel.id)) {
        rerun.add(channel.id)
        return
      }
      delivering.add(channel.id)
      try {
        do {
          rerun.delete(channel.id)
          await deliverChannel(store, channel, channels, config)
        } while (rerun.has(channel.id))
      } finally {
        delivering.delete(channel.id)
      }
    }),
  )
}

async function tick(config: AlertConfig): Promise<void> {
  const state = engine()
  if (state.ticking) return
  state.ticking = true
  let store: Store | null = null
  try {
    store = await getStore()
    await evaluateAlertRound(store, config, (effect) => appRuntime.runPromise(effect))
  } catch (err) {
    console.error('[alerts] evaluation failed:', err instanceof Error ? err.message : String(err))
  } finally {
    state.ticking = false
  }
  if (store) {
    void deliverDue(store).catch((err) => console.error('[alerts] delivery run failed', err))
  }
}

/** Starts the loop once per process; called at server boot. */
export function startAlertEngine(): void {
  const state = engine()
  const config = loadAlertConfig()
  if (state.timer || !config.enabled) return
  state.startedAt = performance.now()
  const { status, channels } = channelSet()
  console.log(
    `[alerts] started, every ${config.intervalMs / 1000}s, channels: ${channels.map((c) => c.id).join(', ') || 'none'}`,
  )
  for (const s of status) {
    if (s.state === 'incomplete') {
      console.warn(`[alerts] ${s.id} is off: missing or invalid ${s.missing.join(', ')}`)
    }
  }
  const activeChannels = channels.map((c) => c.id)
  state.timer = setInterval(() => void tick(config), config.intervalMs)
  // The HTTP server keeps the process alive; the timers must not delay a shutdown.
  state.timer.unref()
  const prune = setInterval(
    () =>
      void getStore()
        .then((store) => pruneNotifications(store))
        .catch((err) => console.error('[alerts] notification prune failed', err)),
    PRUNE_CHECK_MS,
  )
  prune.unref()
  void (async () => {
    try {
      const store = await getStore()
      await failDeliveriesOfOtherChannels(store, activeChannels)
      await pruneNotifications(store)
    } catch (err) {
      console.error('[alerts] startup maintenance failed', err)
    }
    await tick(config)
  })()
}

export interface AlertEngineHealth {
  readonly status: 'ok' | 'starting' | 'stalled' | 'disabled' | 'unknown'
  readonly lastEvaluatedAt: string | null
}

export async function getAlertEngineHealth(options?: {
  readonly store?: Store
  readonly config?: AlertConfig
  readonly startedAt?: number | null
  readonly perfNow?: number
}): Promise<AlertEngineHealth> {
  const config = options?.config ?? loadAlertConfig()
  if (!config.enabled) return { status: 'disabled', lastEvaluatedAt: null }
  let succeededAt: string | null
  let nowMs: number
  try {
    const store = options?.store ?? (await getStore())
    ;({ succeededAt, nowMs } = await readJobSucceededAt(store, ALERTS_JOB))
  } catch {
    return { status: 'unknown', lastEvaluatedAt: null }
  }
  const limit = Math.max(120_000, config.intervalMs * 4)
  if (succeededAt !== null && nowMs - Date.parse(succeededAt) <= limit) {
    return { status: 'ok', lastEvaluatedAt: succeededAt }
  }
  const startedAt = options?.startedAt !== undefined ? options.startedAt : engine().startedAt
  const perfNow = options?.perfNow ?? performance.now()
  if (startedAt !== null && perfNow - startedAt <= limit) {
    return { status: 'starting', lastEvaluatedAt: succeededAt }
  }
  return { status: 'stalled', lastEvaluatedAt: succeededAt }
}

/** Recipients and addresses are for admins only. */
export async function getAlertsOverview(isAdmin: boolean) {
  const store = await getStore()
  const { status, ntfyServer } = channelSet()
  const [{ states, incidents: incidentRows }, notifications, recipients, engineHealth] =
    await Promise.all([
      readAlertSnapshot(store),
      listNotifications(store),
      isAdmin ? listRecipients(store, loadAlertConfig()) : Promise.resolve(null),
      getAlertEngineHealth({ store }),
    ])
  return {
    engine: engineHealth,
    channels: status,
    // The most serious first, then the oldest.
    incidents: incidentRows
      .map(({ id, startedAt }) => {
        const members = states.filter((s) => s.incidentId === id)
        const causes = members.filter((s) => s.suppressedBy === null)
        const severity = maxSeverity(causes.map((s) => s.severity))
        return { id, startedAt, severity, members }
      })
      .sort((a, b) => compareSeverity(a.severity, b.severity)),
    /** Down, but still in the grace period or explained by something else. */
    waiting: states.filter((s) => s.incidentId === null),
    notifications: notifications.map(({ recipientId: _id, recipientName, ...n }) => ({
      ...n,
      recipientName: isAdmin ? recipientName : null,
    })),
    recipients,
    ntfyServer: isAdmin ? ntfyServer : null,
  }
}
export type AlertsOverview = Awaited<ReturnType<typeof getAlertsOverview>>

/** Checks and stores a recipient; throws with a message meant for the admin. */
export async function saveRecipient(input: SaveAlertRecipientInput): Promise<string> {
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
  return saveRecipientRow(await getStore(), {
    id: input.id,
    name,
    groups: [...new Set(input.groups.map((g) => g.trim()).filter(Boolean))],
    enabled: input.enabled,
    ntfyTopic: addresses.ntfy,
    email: addresses.email,
    telegramChatId: addresses.telegram,
  })
}

export async function deleteRecipient(id: string): Promise<void> {
  await deleteRecipientRow(await getStore(), id)
}

/** Sends a test message to one recipient now and reports how each channel went. */
export async function sendTestNotification(
  recipientId: string,
  severity: AlertSeverity,
  store?: Store,
  channels: AlertChannelSet = channelSet(),
  config: AlertConfig = loadAlertConfig(),
) {
  const activeStore = store ?? (await getStore())
  const recipient = (await listRecipients(activeStore, config, channels)).find(
    (r) => r.id === recipientId,
  )
  if (!recipient) throw new Error('This recipient no longer exists.')
  if (!recipient.enabled) throw new Error('This recipient is switched off.')
  if (recipient.channels.length === 0) {
    throw new Error('This recipient has no address on a configured channel.')
  }
  const id = await createNotification(activeStore, 'test', {
    recipient,
    message: {
      title: `🔔 Test: ${SEVERITY_LABELS[severity]}`,
      body: `This is a test. ${SEVERITY_LABELS[severity]} alerts sound like this one.`,
      severity,
    },
    channels: recipient.channels,
  })
  void deliverDue(activeStore, channels, config).catch((err) =>
    console.error('[alerts] delivery run failed', err),
  )
  const deadline = performance.now() + TEST_WAIT_MS
  for (;;) {
    const record = await getNotification(activeStore, id)
    if (!record) throw new Error('The test notification is no longer there.')
    const settled = record.deliveries.every(
      (d) => d.status !== 'pending' || d.lastError !== null,
    )
    if (settled || performance.now() >= deadline) {
      return { id: record.id, kind: record.kind, deliveries: record.deliveries }
    }
    const waitMs = Math.min(TEST_POLL_MS, Math.max(0, deadline - performance.now()))
    await new Promise((r) => setTimeout(r, waitMs))
  }
}
