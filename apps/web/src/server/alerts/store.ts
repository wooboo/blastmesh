import crypto from 'node:crypto'
import { and, asc, desc, eq, inArray, lt, lte } from 'drizzle-orm'
import type { AppDatabase } from '@/db/client'
import * as schema from '@/db/schema'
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

export function listAlertStates(db: AppDatabase): ReadonlyArray<AlertState> {
  return db.select().from(schema.alertStates).orderBy(asc(schema.alertStates.since)).all()
}

export function listIncidents(db: AppDatabase): ReadonlyArray<IncidentState> {
  return db
    .select()
    .from(schema.alertIncidents)
    .orderBy(asc(schema.alertIncidents.startedAt))
    .all()
}

export type RecipientRow = typeof schema.alertRecipients.$inferSelect

export function listRecipientRows(db: AppDatabase): ReadonlyArray<RecipientRow> {
  return db.select().from(schema.alertRecipients).orderBy(asc(schema.alertRecipients.name)).all()
}

export function saveRecipientRow(
  db: AppDatabase,
  { id, ...values }: SaveAlertRecipientInput,
  nowMs: number,
): string {
  const updatedAt = new Date(nowMs).toISOString()
  if (id === null) {
    const created = `rcp-${crypto.randomUUID()}`
    db.insert(schema.alertRecipients)
      .values({ id: created, ...values, createdAt: updatedAt, updatedAt })
      .run()
    return created
  }
  const { changes } = db
    .update(schema.alertRecipients)
    .set({ ...values, updatedAt })
    .where(eq(schema.alertRecipients.id, id))
    .run()
  if (changes === 0) throw new Error('This recipient no longer exists.')
  return id
}

export function deleteRecipientRow(db: AppDatabase, id: string): void {
  db.delete(schema.alertRecipients).where(eq(schema.alertRecipients.id, id)).run()
}

export interface NewNotification {
  readonly recipient: { readonly id: string; readonly name: string }
  readonly message: AlertMessage
  /** Channels the recipient can be reached on now. */
  readonly channels: ReadonlyArray<AlertChannelId>
}

export function createNotification(
  db: Pick<AppDatabase, 'insert'>,
  kind: NotificationKind,
  { recipient, message, channels }: NewNotification,
  nowMs: number,
): string {
  const id = `ntf-${crypto.randomUUID()}`
  const nowIso = new Date(nowMs).toISOString()
  db.insert(schema.alertNotifications)
    .values({
      id,
      kind,
      recipientId: recipient.id,
      recipientName: recipient.name,
      ...message,
      createdAt: nowIso,
    })
    .run()
  for (const channel of channels) {
    db.insert(schema.alertDeliveries)
      .values({
        id: `dlv-${crypto.randomUUID()}`,
        notificationId: id,
        channel,
        status: 'pending',
        nextAttemptAt: nowIso,
      })
      .run()
  }
  return id
}

/** Saves the new state and its messages together, so a crash cannot lose or repeat one. */
export function commitEvaluation(
  db: AppDatabase,
  next: {
    readonly states: ReadonlyArray<AlertState>
    readonly incidents: ReadonlyArray<IncidentState>
    readonly notifications: ReadonlyArray<NewNotification>
  },
  nowMs: number,
): void {
  db.transaction((tx) => {
    tx.delete(schema.alertStates).run()
    for (const state of next.states) tx.insert(schema.alertStates).values({ ...state }).run()
    tx.delete(schema.alertIncidents).run()
    for (const incident of next.incidents) {
      tx.insert(schema.alertIncidents).values({ ...incident }).run()
    }
    for (const n of next.notifications) createNotification(tx, 'alert', n, nowMs)
  })
}

export function listDueDeliveries(
  db: AppDatabase,
  channel: AlertChannelId,
  nowMs: number,
  limit = 100,
) {
  return db
    .select({
      id: schema.alertDeliveries.id,
      attempts: schema.alertDeliveries.attempts,
      recipientId: schema.alertNotifications.recipientId,
      title: schema.alertNotifications.title,
      body: schema.alertNotifications.body,
      severity: schema.alertNotifications.severity,
      createdAt: schema.alertNotifications.createdAt,
    })
    .from(schema.alertDeliveries)
    .innerJoin(
      schema.alertNotifications,
      eq(schema.alertDeliveries.notificationId, schema.alertNotifications.id),
    )
    .where(
      and(
        eq(schema.alertDeliveries.channel, channel),
        eq(schema.alertDeliveries.status, 'pending'),
        lte(schema.alertDeliveries.nextAttemptAt, new Date(nowMs).toISOString()),
      ),
    )
    .orderBy(asc(schema.alertNotifications.createdAt))
    .limit(limit)
    .all()
}

export function markDelivered(db: AppDatabase, id: string, attempts: number, nowMs: number): void {
  db.update(schema.alertDeliveries)
    .set({
      status: 'sent',
      attempts,
      lastError: null,
      deliveredAt: new Date(nowMs).toISOString(),
    })
    .where(eq(schema.alertDeliveries.id, id))
    .run()
}

export function markFailedAttempt(
  db: AppDatabase,
  delivery: { readonly id: string; readonly createdAt: string },
  attempts: number,
  error: string,
  nowMs: number,
): void {
  const expired = nowMs - Date.parse(delivery.createdAt) > DELIVERY_MAX_AGE_MS
  db.update(schema.alertDeliveries)
    .set({
      status: expired ? 'failed' : 'pending',
      attempts,
      lastError: error,
      nextAttemptAt: new Date(nowMs + retryDelayMs(attempts)).toISOString(),
    })
    .where(eq(schema.alertDeliveries.id, delivery.id))
    .run()
}

/** Ends a delivery that no retry can help. */
export function markUndeliverable(db: AppDatabase, id: string, error: string): void {
  db.update(schema.alertDeliveries)
    .set({ status: 'failed', lastError: error })
    .where(eq(schema.alertDeliveries.id, id))
    .run()
}

/** Pending messages of a channel that was switched off would otherwise wait forever. */
export function failDeliveriesOfOtherChannels(
  db: AppDatabase,
  active: ReadonlyArray<AlertChannelId>,
): void {
  const off = (['ntfy', 'email', 'telegram'] as const).filter((c) => !active.includes(c))
  if (off.length === 0) return
  db.update(schema.alertDeliveries)
    .set({ status: 'failed', lastError: 'channel is no longer configured' })
    .where(
      and(
        eq(schema.alertDeliveries.status, 'pending'),
        inArray(schema.alertDeliveries.channel, off),
      ),
    )
    .run()
}

export function pruneNotifications(db: AppDatabase, nowMs: number): void {
  db.delete(schema.alertNotifications)
    .where(
      lt(schema.alertNotifications.createdAt, new Date(nowMs - RETENTION_MS).toISOString()),
    )
    .run()
}

export function listNotifications(db: AppDatabase, limit = 50): ReadonlyArray<NotificationRecord> {
  const rows = db
    .select()
    .from(schema.alertNotifications)
    .orderBy(desc(schema.alertNotifications.createdAt))
    .limit(limit)
    .all()
  if (rows.length === 0) return []
  const deliveries = db
    .select()
    .from(schema.alertDeliveries)
    .where(inArray(schema.alertDeliveries.notificationId, rows.map((r) => r.id)))
    .orderBy(asc(schema.alertDeliveries.channel))
    .all()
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
}
