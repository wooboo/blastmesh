import crypto from 'node:crypto'
import { and, asc, desc, eq, gt, inArray, isNotNull, lt, lte, notInArray, sql } from 'drizzle-orm'
import type { Store, Tables, TxDb } from '@/db/client'
import type * as schema from '@/db/schema'
import type { AlertMessage } from '@/domain/alert-routing'
import type { AlertState, IncidentState } from '@/domain/alerts'
import type { SaveAlertRecipientInput } from '@/domain/schema'
import type { AlertSeverity } from '@/domain/severity'
import { finishRoundTx, startRoundTx, type Round } from '../jobs'
import type { AlertChannelId } from './channels'

export type NotificationKind = 'alert' | 'test'
export type DeliveryStatus = 'pending' | 'sent' | 'failed'

export interface NotificationRecord {
  readonly id: string
  readonly kind: NotificationKind
  readonly recipientId: string
  readonly recipientName: string
  readonly severity: AlertSeverity
  readonly title: string
  readonly body: string
  readonly createdAt: string
  readonly deliveries: ReadonlyArray<{
    readonly channel: AlertChannelId
    readonly status: DeliveryStatus
    readonly attempts: number
    readonly lastError: string | null
    readonly deliveredAt: string | null
  }>
}

export interface ClaimedDelivery {
  readonly id: string
  readonly attempts: number
  readonly recipientId: string
  readonly title: string
  readonly body: string
  readonly severity: AlertSeverity
  readonly createdAt: string
}

/** Give up on a delivery after this long; the message is no longer useful. */
const DELIVERY_MAX_AGE_MS = 3 * 24 * 3_600_000
const RETENTION_MS = 90 * 24 * 3_600_000
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 3_600_000
export const DELIVERY_CLAIM_MS = 2 * 60_000
const CLAIM_FUTURE_SLACK_MS = 60_000
const NOTIFICATIONS_JOB = 'notifications'
const PRUNE_INTERVAL_MS = 24 * 3_600_000

export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1))
}

/** Reads alert states and open incidents together from one consistent point in time. */
export async function readAlertSnapshot(store: Store): Promise<{
  readonly states: ReadonlyArray<AlertState>
  readonly incidents: ReadonlyArray<IncidentState>
}> {
  return store.transaction(async (tx) => {
    const { t } = store
    const states = await tx.select().from(t.alertStates).orderBy(asc(t.alertStates.since))
    const incidents = await tx
      .select()
      .from(t.alertIncidents)
      .orderBy(asc(t.alertIncidents.startedAt))
    return { states, incidents }
  })
}

export type RecipientRow = typeof schema.alertRecipients.$inferSelect

export async function listRecipientRows(store: Store): Promise<ReadonlyArray<RecipientRow>> {
  const { db, t } = store
  return db.select().from(t.alertRecipients).orderBy(asc(t.alertRecipients.name))
}

export async function saveRecipientRow(
  store: Store,
  { id, ...values }: SaveAlertRecipientInput,
): Promise<string> {
  return store.transaction(async (tx) => {
    const { t } = store
    const updatedAt = new Date(await store.dialect.now(tx)).toISOString()
    if (id === null) {
      const created = `rcp-${crypto.randomUUID()}`
      await tx
        .insert(t.alertRecipients)
        .values({ id: created, ...values, createdAt: updatedAt, updatedAt })
      return created
    }
    const updated = await tx
      .update(t.alertRecipients)
      .set({ ...values, updatedAt })
      .where(eq(t.alertRecipients.id, id))
      .returning({ id: t.alertRecipients.id })
    if (updated.length === 0) throw new Error('This recipient no longer exists.')
    return id
  })
}

export async function deleteRecipientRow(store: Store, id: string): Promise<void> {
  await store.transaction(async (tx) => {
    await tx.delete(store.t.alertRecipients).where(eq(store.t.alertRecipients.id, id))
  })
}

export interface NewNotification {
  readonly recipient: { readonly id: string; readonly name: string }
  readonly message: AlertMessage
  /** Channels the recipient can be reached on now. */
  readonly channels: ReadonlyArray<AlertChannelId>
}

async function createNotificationTx(
  tx: TxDb,
  t: Tables,
  kind: NotificationKind,
  { recipient, message, channels }: NewNotification,
  createdAtMs: number,
  nextAttemptAtMs: number,
): Promise<string> {
  const id = `ntf-${crypto.randomUUID()}`
  await tx.insert(t.alertNotifications).values({
    id,
    kind,
    recipientId: recipient.id,
    recipientName: recipient.name,
    ...message,
    createdAt: new Date(createdAtMs).toISOString(),
  })
  if (channels.length > 0) {
    const nextAttemptAt = new Date(nextAttemptAtMs).toISOString()
    await tx.insert(t.alertDeliveries).values(
      channels.map((channel) => ({
        id: `dlv-${crypto.randomUUID()}`,
        notificationId: id,
        channel,
        status: 'pending' as const,
        nextAttemptAt,
      })),
    )
  }
  return id
}

export async function createNotification(
  store: Store,
  kind: NotificationKind,
  input: NewNotification,
): Promise<string> {
  return store.transaction(async (tx) => {
    const nowMs = await store.dialect.now(tx)
    return createNotificationTx(tx, store.t, kind, input, nowMs, nowMs)
  })
}

/** Bounded so multi-row inserts stay well below SQLite's 32,766 variable limit. */
const INSERT_BATCH_SIZE = 500

/**
 * Saves the new state and its messages together if `round` is still ours, so a crash or a late
 * evaluation cannot lose or repeat a message.
 */
export async function commitEvaluation(
  store: Store,
  round: Round,
  next: {
    readonly states: ReadonlyArray<AlertState>
    readonly incidents: ReadonlyArray<IncidentState>
    readonly notifications: ReadonlyArray<NewNotification>
  },
): Promise<boolean> {
  return store.transaction(async (tx) => {
    if (!(await finishRoundTx(tx, store, round))) return false
    const { t } = store
    await tx.delete(t.alertStates)
    for (let i = 0; i < next.states.length; i += INSERT_BATCH_SIZE) {
      await tx
        .insert(t.alertStates)
        .values(next.states.slice(i, i + INSERT_BATCH_SIZE).map((s) => ({ ...s })))
    }
    await tx.delete(t.alertIncidents)
    for (let i = 0; i < next.incidents.length; i += INSERT_BATCH_SIZE) {
      await tx
        .insert(t.alertIncidents)
        .values(next.incidents.slice(i, i + INSERT_BATCH_SIZE).map((inc) => ({ ...inc })))
    }
    // Offset createdAt by 1 ms per message so multiple messages in one round keep a defined order,
    // while nextAttemptAt stays at round.nowMs so every message is due right away.
    for (let i = 0; i < next.notifications.length; i++) {
      await createNotificationTx(tx, t, 'alert', next.notifications[i]!, round.nowMs + i, round.nowMs)
    }
    return true
  })
}

/**
 * Claims the oldest due delivery of `channel` for a recipient not in `exceptRecipients` and with
 * no actively claimed pending delivery on this channel (one message in flight per recipient and
 * channel, oldest first).
 *
 * A message that failed waits for its retry (`claimed_until` is cleared and `next_attempt_at` is
 * in the future) and does not hold up newer ones: otherwise one message that a service refuses
 * would block every later alert for three days.
 */
export async function claimDelivery(
  store: Store,
  channel: AlertChannelId,
  exceptRecipients: Iterable<string> = [],
): Promise<ClaimedDelivery | null> {
  const excluded = [...exceptRecipients]
  return store.transaction(async (tx) => {
    const { t } = store
    const nowMs = await store.dialect.now(tx)
    const nowIso = new Date(nowMs).toISOString()
    const claimUntilIso = new Date(nowMs + DELIVERY_CLAIM_MS).toISOString()
    // A claim further in the future than claim + 60 s means the clock was set back; treat as expired.
    const maxClaimUntilIso = new Date(
      nowMs + DELIVERY_CLAIM_MS + CLAIM_FUTURE_SLACK_MS,
    ).toISOString()

    const busyRecipients = tx
      .select({ recipientId: t.alertNotifications.recipientId })
      .from(t.alertDeliveries)
      .innerJoin(
        t.alertNotifications,
        eq(t.alertDeliveries.notificationId, t.alertNotifications.id),
      )
      .where(
        and(
          eq(t.alertDeliveries.channel, channel),
          eq(t.alertDeliveries.status, 'pending'),
          isNotNull(t.alertDeliveries.claimedUntil),
          gt(t.alertDeliveries.claimedUntil, nowIso),
          lte(t.alertDeliveries.claimedUntil, maxClaimUntilIso),
        ),
      )

    const [picked] = await tx
      .select({
        id: t.alertDeliveries.id,
        recipientId: t.alertNotifications.recipientId,
        title: t.alertNotifications.title,
        body: t.alertNotifications.body,
        severity: t.alertNotifications.severity,
        createdAt: t.alertNotifications.createdAt,
      })
      .from(t.alertDeliveries)
      .innerJoin(
        t.alertNotifications,
        eq(t.alertDeliveries.notificationId, t.alertNotifications.id),
      )
      .where(
        and(
          eq(t.alertDeliveries.channel, channel),
          eq(t.alertDeliveries.status, 'pending'),
          lte(t.alertDeliveries.nextAttemptAt, nowIso),
          notInArray(t.alertNotifications.recipientId, busyRecipients),
          ...(excluded.length > 0
            ? [notInArray(t.alertNotifications.recipientId, excluded)]
            : []),
        ),
      )
      .orderBy(asc(t.alertNotifications.createdAt), asc(t.alertNotifications.id))
      .limit(1)

    if (!picked) return null

    const [updated] = await tx
      .update(t.alertDeliveries)
      .set({
        attempts: sql`${t.alertDeliveries.attempts} + 1`,
        claimedUntil: claimUntilIso,
      })
      .where(eq(t.alertDeliveries.id, picked.id))
      .returning({ attempts: t.alertDeliveries.attempts })

    return updated ? { ...picked, attempts: Number(updated.attempts) } : null
  })
}

/**
 * Always wins regardless of current status or claim holder: what went out is sent, and another
 * sender's later failure must not send it again.
 */
export async function markDelivered(store: Store, id: string): Promise<void> {
  await store.transaction(async (tx) => {
    const nowMs = await store.dialect.now(tx)
    await tx
      .update(store.t.alertDeliveries)
      .set({
        status: 'sent',
        claimedUntil: null,
        lastError: null,
        deliveredAt: new Date(nowMs).toISOString(),
      })
      .where(eq(store.t.alertDeliveries.id, id))
  })
}

export async function markFailedAttempt(
  store: Store,
  delivery: { readonly id: string; readonly createdAt: string; readonly attempts: number },
  error: string,
): Promise<void> {
  await store.transaction(async (tx) => {
    const nowMs = await store.dialect.now(tx)
    const expired = nowMs - Date.parse(delivery.createdAt) > DELIVERY_MAX_AGE_MS
    await tx
      .update(store.t.alertDeliveries)
      .set({
        status: expired ? 'failed' : 'pending',
        claimedUntil: null,
        lastError: error,
        nextAttemptAt: new Date(nowMs + retryDelayMs(delivery.attempts)).toISOString(),
      })
      .where(
        and(
          eq(store.t.alertDeliveries.id, delivery.id),
          eq(store.t.alertDeliveries.status, 'pending'),
          eq(store.t.alertDeliveries.attempts, delivery.attempts),
        ),
      )
  })
}

/** Ends a delivery that no retry can help, keeping `attempts` at what it was before the claim. */
export async function markUndeliverable(
  store: Store,
  delivery: { readonly id: string; readonly attempts: number },
  error: string,
): Promise<void> {
  await store.transaction(async (tx) => {
    await tx
      .update(store.t.alertDeliveries)
      .set({
        status: 'failed',
        attempts: Math.max(0, delivery.attempts - 1),
        claimedUntil: null,
        lastError: error,
      })
      .where(
        and(
          eq(store.t.alertDeliveries.id, delivery.id),
          eq(store.t.alertDeliveries.status, 'pending'),
          eq(store.t.alertDeliveries.attempts, delivery.attempts),
        ),
      )
  })
}

/** Pending messages of a channel that was switched off would otherwise wait forever. */
export async function failDeliveriesOfOtherChannels(
  store: Store,
  active: ReadonlyArray<AlertChannelId>,
): Promise<void> {
  const off = (['ntfy', 'email', 'telegram'] as const).filter((c) => !active.includes(c))
  if (off.length === 0) return
  await store.transaction(async (tx) => {
    await tx
      .update(store.t.alertDeliveries)
      .set({ status: 'failed', claimedUntil: null, lastError: 'channel is no longer configured' })
      .where(
        and(
          eq(store.t.alertDeliveries.status, 'pending'),
          inArray(store.t.alertDeliveries.channel, off),
        ),
      )
  })
}

export async function pruneNotifications(store: Store): Promise<boolean> {
  return store.transaction(async (tx) => {
    const round = await startRoundTx(tx, store, NOTIFICATIONS_JOB, PRUNE_INTERVAL_MS)
    if (!round) return false
    await tx
      .delete(store.t.alertNotifications)
      .where(
        lt(
          store.t.alertNotifications.createdAt,
          new Date(round.nowMs - RETENTION_MS).toISOString(),
        ),
      )
    await finishRoundTx(tx, store, round)
    return true
  })
}

export async function getNotification(
  store: Store,
  id: string,
): Promise<NotificationRecord | null> {
  return store.transaction(async (tx) => {
    const { t } = store
    const [row] = await tx
      .select()
      .from(t.alertNotifications)
      .where(eq(t.alertNotifications.id, id))
    if (!row) return null
    const deliveries = await tx
      .select()
      .from(t.alertDeliveries)
      .where(eq(t.alertDeliveries.notificationId, row.id))
      .orderBy(asc(t.alertDeliveries.channel))
    return {
      ...row,
      deliveries: deliveries.map(({ channel, status, attempts, lastError, deliveredAt }) => ({
        channel,
        status,
        attempts,
        lastError,
        deliveredAt,
      })),
    }
  })
}

export async function listNotifications(
  store: Store,
  limit = 50,
): Promise<ReadonlyArray<NotificationRecord>> {
  return store.transaction(async (tx) => {
    const { t } = store
    const rows = await tx
      .select()
      .from(t.alertNotifications)
      .orderBy(desc(t.alertNotifications.createdAt), desc(t.alertNotifications.id))
      .limit(limit)
    if (rows.length === 0) return []
    const deliveries = await tx
      .select()
      .from(t.alertDeliveries)
      .where(
        inArray(
          t.alertDeliveries.notificationId,
          rows.map((r) => r.id),
        ),
      )
      .orderBy(asc(t.alertDeliveries.channel))
    return rows.map((row) => ({
      ...row,
      deliveries: deliveries
        .filter((d) => d.notificationId === row.id)
        .map(({ channel, status, attempts, lastError, deliveredAt }) => ({
          channel,
          status,
          attempts,
          lastError,
          deliveredAt,
        })),
    }))
  })
}
