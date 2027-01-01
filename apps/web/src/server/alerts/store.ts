import crypto from 'node:crypto'
import { and, asc, desc, eq, inArray, lt, lte } from 'drizzle-orm'
import type { Store, Tables, TxDb } from '@/db/client'
import type * as schema from '@/db/schema'
import type { AlertMessage } from '@/domain/alert-routing'
import type { AlertState, IncidentState } from '@/domain/alerts'
import type { SaveAlertRecipientInput } from '@/domain/schema'
import type { AlertSeverity } from '@/domain/severity'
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

/** Give up on a delivery after this long; the message is no longer useful. */
const DELIVERY_MAX_AGE_MS = 3 * 24 * 3_600_000
const RETENTION_MS = 90 * 24 * 3_600_000
const RETRY_BASE_MS = 30_000
const RETRY_MAX_MS = 3_600_000

export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1))
}

export async function listAlertStates(store: Store): Promise<ReadonlyArray<AlertState>> {
  const { db, t } = store
  return db.select().from(t.alertStates).orderBy(asc(t.alertStates.since))
}

export async function listIncidents(store: Store): Promise<ReadonlyArray<IncidentState>> {
  const { db, t } = store
  return db.select().from(t.alertIncidents).orderBy(asc(t.alertIncidents.startedAt))
}

export type RecipientRow = typeof schema.alertRecipients.$inferSelect

export async function listRecipientRows(store: Store): Promise<ReadonlyArray<RecipientRow>> {
  const { db, t } = store
  return db.select().from(t.alertRecipients).orderBy(asc(t.alertRecipients.name))
}

export async function saveRecipientRow(
  store: Store,
  { id, ...values }: SaveAlertRecipientInput,
  nowMs: number,
): Promise<string> {
  const updatedAt = new Date(nowMs).toISOString()
  return store.transaction(async (tx) => {
    const { t } = store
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
  nowMs: number,
): Promise<string> {
  const id = `ntf-${crypto.randomUUID()}`
  const nowIso = new Date(nowMs).toISOString()
  await tx.insert(t.alertNotifications).values({
    id,
    kind,
    recipientId: recipient.id,
    recipientName: recipient.name,
    ...message,
    createdAt: nowIso,
  })
  if (channels.length > 0) {
    await tx.insert(t.alertDeliveries).values(
      channels.map((channel) => ({
        id: `dlv-${crypto.randomUUID()}`,
        notificationId: id,
        channel,
        status: 'pending' as const,
        nextAttemptAt: nowIso,
      })),
    )
  }
  return id
}

export async function createNotification(
  store: Store,
  kind: NotificationKind,
  input: NewNotification,
  nowMs: number,
): Promise<string> {
  return store.transaction((tx) => createNotificationTx(tx, store.t, kind, input, nowMs))
}

/** Bounded so multi-row inserts stay well below SQLite's 32,766 variable limit. */
const INSERT_BATCH_SIZE = 500

/** Saves the new state and its messages together, so a crash cannot lose or repeat one. */
export async function commitEvaluation(
  store: Store,
  next: {
    readonly states: ReadonlyArray<AlertState>
    readonly incidents: ReadonlyArray<IncidentState>
    readonly notifications: ReadonlyArray<NewNotification>
  },
  nowMs: number,
): Promise<void> {
  await store.transaction(async (tx) => {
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
    for (const n of next.notifications) {
      await createNotificationTx(tx, t, 'alert', n, nowMs)
    }
  })
}

export async function listDueDeliveries(
  store: Store,
  channel: AlertChannelId,
  nowMs: number,
  limit = 100,
) {
  const { db, t } = store
  return db
    .select({
      id: t.alertDeliveries.id,
      attempts: t.alertDeliveries.attempts,
      recipientId: t.alertNotifications.recipientId,
      title: t.alertNotifications.title,
      body: t.alertNotifications.body,
      severity: t.alertNotifications.severity,
      createdAt: t.alertNotifications.createdAt,
    })
    .from(t.alertDeliveries)
    .innerJoin(t.alertNotifications, eq(t.alertDeliveries.notificationId, t.alertNotifications.id))
    .where(
      and(
        eq(t.alertDeliveries.channel, channel),
        eq(t.alertDeliveries.status, 'pending'),
        lte(t.alertDeliveries.nextAttemptAt, new Date(nowMs).toISOString()),
      ),
    )
    .orderBy(asc(t.alertNotifications.createdAt))
    .limit(limit)
}

export async function markDelivered(
  store: Store,
  id: string,
  attempts: number,
  nowMs: number,
): Promise<void> {
  await store.transaction(async (tx) => {
    await tx
      .update(store.t.alertDeliveries)
      .set({
        status: 'sent',
        attempts,
        lastError: null,
        deliveredAt: new Date(nowMs).toISOString(),
      })
      .where(eq(store.t.alertDeliveries.id, id))
  })
}

export async function markFailedAttempt(
  store: Store,
  delivery: { readonly id: string; readonly createdAt: string },
  attempts: number,
  error: string,
  nowMs: number,
): Promise<void> {
  const expired = nowMs - Date.parse(delivery.createdAt) > DELIVERY_MAX_AGE_MS
  await store.transaction(async (tx) => {
    await tx
      .update(store.t.alertDeliveries)
      .set({
        status: expired ? 'failed' : 'pending',
        attempts,
        lastError: error,
        nextAttemptAt: new Date(nowMs + retryDelayMs(attempts)).toISOString(),
      })
      .where(eq(store.t.alertDeliveries.id, delivery.id))
  })
}

/** Ends a delivery that no retry can help. */
export async function markUndeliverable(
  store: Store,
  id: string,
  error: string,
): Promise<void> {
  await store.transaction(async (tx) => {
    await tx
      .update(store.t.alertDeliveries)
      .set({ status: 'failed', lastError: error })
      .where(eq(store.t.alertDeliveries.id, id))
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
      .set({ status: 'failed', lastError: 'channel is no longer configured' })
      .where(
        and(
          eq(store.t.alertDeliveries.status, 'pending'),
          inArray(store.t.alertDeliveries.channel, off),
        ),
      )
  })
}

export async function pruneNotifications(store: Store, nowMs: number): Promise<void> {
  await store.transaction(async (tx) => {
    await tx
      .delete(store.t.alertNotifications)
      .where(lt(store.t.alertNotifications.createdAt, new Date(nowMs - RETENTION_MS).toISOString()))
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
      .orderBy(desc(t.alertNotifications.createdAt))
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
