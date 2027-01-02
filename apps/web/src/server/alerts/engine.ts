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
  listDeliveries,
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
/** SMTP takes up to 15 s per step; a whole attempt must end well before its claim does. */
const ATTEMPT_TIMEOUT_MS = 90_000
const PRUNE_CHECK_MS = 3_600_000
const TEST_WAIT_MS = 45_000
const TEST_POLL_MS = 200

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
  pruneTimer: ReturnType<typeof setInterval> | null
  shuttingDown: boolean
  /** From `performance.now()`. */
  startedAt: number | null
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
    pruneTimer: null,
    shuttingDown: false,
    startedAt: null,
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
export async function listRecipients(
  store: Store,
  config: AlertConfig,
): Promise<ReadonlyArray<RecipientDetails>> {
  const { channels, defaultAddresses } = channelSet()
  const reachable = (addresses: AlertAddresses) =>
    channels.map((c) => c.id).filter((id) => addresses[id] !== null)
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

/** Evaluates the alerts when a round is due. False: not due, or another process took the round over. */
export async function evaluateAlertRound(
  store: Store,
  config: AlertConfig,
  runService: RunService,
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
        const snapshots = yield* Effect.all(
          all.map((g) => svc.getMeshSnapshot(null, g.slug, round.nowMs)),
        )
        // A graph deleted since it was listed comes back as another one.
        return snapshots.filter((s, i) => s.graph.id === all[i]!.id)
      }),
    )
    const [{ states: previous, incidents: prevIncidents }, allRecipients] = await Promise.all([
      readAlertSnapshot(store),
      listRecipients(store, config),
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
    if (!saved) console.warn('[alerts] evaluation took too long, another process took over')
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
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      channel.send(address, delivery, delivery.id),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new DeliveryError(`${channel.id}: timed out`)),
          ATTEMPT_TIMEOUT_MS,
        )
        timer.unref()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Sends what is due on one channel. Several processes can do this at once. */
export async function deliverChannel(store: Store, channel: AlertChannel): Promise<void> {
  // After a failure the rest of that recipient's messages wait for the next run; others go on.
  const failing = new Set<string>()
  for (;;) {
    if (engine().shuttingDown) return
    const delivery = await claimDelivery(store, channel.id, failing)
    if (!delivery) return
    // After the claim: an earlier list would lack a recipient added during this run.
    const recipient = (await listRecipients(store, loadAlertConfig())).find(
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
    } catch (err) {
      const reason = err instanceof DeliveryError ? err.message : `${channel.id}: unexpected error`
      await markFailedAttempt(store, delivery, reason)
      console.warn(`[alerts] delivery attempt ${delivery.attempts} failed: ${reason}`)
      failing.add(delivery.recipientId)
      continue
    }
    await markDelivered(store, delivery.id)
  }
}

/** Runs every channel on its own, so a slow or broken one cannot hold up the others. */
export async function deliverDue(store: Store): Promise<void> {
  const { delivering } = engine()
  await Promise.all(
    channelSet().channels.map(async (channel) => {
      if (delivering.has(channel.id)) return
      delivering.add(channel.id)
      try {
        await deliverChannel(store, channel)
      } finally {
        delivering.delete(channel.id)
      }
    }),
  )
}

export async function tick(config: AlertConfig): Promise<void> {
  const state = engine()
  if (state.ticking || state.shuttingDown) return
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
  state.pruneTimer = prune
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

/** Stops scheduling new rounds or deliveries while letting any in-flight delivery finish. */
export function stopAlertEngine(): void {
  const state = engine()
  state.shuttingDown = true
  if (state.timer) {
    clearInterval(state.timer)
    state.timer = null
  }
  if (state.pruneTimer) {
    clearInterval(state.pruneTimer)
    state.pruneTimer = null
  }
}

export interface AlertEngineHealth {
  readonly status: 'ok' | 'starting' | 'stalled' | 'disabled' | 'unknown'
  readonly lastEvaluatedAt: string | null
}

/** `uptimeMs` is how long the engine of this process has been running; null when it is not. */
export function describeEngine(
  config: AlertConfig,
  succeededAt: string | null,
  nowMs: number,
  uptimeMs: number | null,
): AlertEngineHealth {
  const limit = Math.max(120_000, config.intervalMs * 4)
  const recent = succeededAt !== null && nowMs - Date.parse(succeededAt) <= limit
  const starting = uptimeMs !== null && uptimeMs <= limit
  return {
    status: recent ? 'ok' : starting ? 'starting' : 'stalled',
    lastEvaluatedAt: succeededAt,
  }
}

/** The last round of any process counts, not only of this one. */
export async function getAlertEngineHealth(): Promise<AlertEngineHealth> {
  const config = loadAlertConfig()
  if (!config.enabled) return { status: 'disabled', lastEvaluatedAt: null }
  try {
    const { succeededAt, nowMs } = await readJobSucceededAt(await getStore(), ALERTS_JOB)
    const { startedAt } = engine()
    const uptimeMs = startedAt === null ? null : performance.now() - startedAt
    return describeEngine(config, succeededAt, nowMs, uptimeMs)
  } catch (err) {
    console.error('[alerts] cannot read the last round', err)
    return { status: 'unknown', lastEvaluatedAt: null }
  }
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
      getAlertEngineHealth(),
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
) {
  const store = await getStore()
  const recipient = (await listRecipients(store, loadAlertConfig())).find(
    (r) => r.id === recipientId,
  )
  if (!recipient) throw new Error('This recipient no longer exists.')
  if (!recipient.enabled) throw new Error('This recipient is switched off.')
  if (recipient.channels.length === 0) {
    throw new Error('This recipient has no address on a configured channel.')
  }
  const id = await createNotification(store, 'test', {
    recipient,
    message: {
      title: `🔔 Test: ${SEVERITY_LABELS[severity]}`,
      body: `This is a test. ${SEVERITY_LABELS[severity]} alerts sound like this one.`,
      severity,
    },
    channels: recipient.channels,
  })
  const deadline = performance.now() + TEST_WAIT_MS
  for (;;) {
    const deliveries = await listDeliveries(store, id)
    const settled = deliveries.every((d) => d.status !== 'pending' || d.lastError !== null)
    if (settled || performance.now() >= deadline) return { id, kind: 'test' as const, deliveries }
    // Not awaited: a run may be busy with other messages, and another process may send this one.
    // Repeated, because a run in progress can pass over this message.
    void deliverDue(store).catch((err) => console.error('[alerts] delivery run failed', err))
    await new Promise((r) => setTimeout(r, TEST_POLL_MS))
  }
}
