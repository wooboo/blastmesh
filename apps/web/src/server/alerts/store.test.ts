import { describe, expect, it } from 'vitest'
import { createDatabase } from '@/db/client'
import {
  commitEvaluation,
  failDeliveriesOfOtherChannels,
  listDueDeliveries,
  listIncidents,
  listNotifications,
  listRecipientRows,
  markDelivered,
  markFailedAttempt,
  pruneNotifications,
  retryDelayMs,
  saveRecipientRow,
} from './store'

const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const DAY = 24 * 3_600_000

function setup() {
  const { db } = createDatabase(':memory:', { runSeed: false })
  const send = (recipientId: string) =>
    commitEvaluation(
      db,
      {
        states: [],
        incidents: [{ id: 'inc-1', startedAt: new Date(T0).toISOString(), told: [] }],
        notifications: [
          {
            recipient: { id: recipientId, name: recipientId },
            message: { title: 't', body: 'b', severity: 'critical' },
            channels: ['ntfy', 'email'],
          },
        ],
      },
      T0,
    )
  return { db, send }
}

describe('alert outbox', () => {
  it('tracks each recipient and channel on its own', () => {
    const { db, send } = setup()
    send('anna')
    send('ben')
    const ntfy = listDueDeliveries(db, 'ntfy', T0)
    expect(ntfy.map((d) => d.recipientId).sort()).toEqual(['anna', 'ben'])
    markDelivered(db, ntfy[0]!.id, 1, T0)
    markFailedAttempt(db, ntfy[1]!, 1, 'ntfy: HTTP 500', T0)

    expect(listDueDeliveries(db, 'ntfy', T0)).toEqual([])
    expect(listDueDeliveries(db, 'email', T0)).toHaveLength(2)
    expect(listDueDeliveries(db, 'ntfy', T0 + retryDelayMs(1)).map((d) => d.id)).toEqual([
      ntfy[1]!.id,
    ])
    expect(listIncidents(db)).toHaveLength(1)
  })

  it('backs off, then gives up after three days', () => {
    const { db, send } = setup()
    expect([1, 2, 3, 20].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 3_600_000])
    send('anna')
    const [d] = listDueDeliveries(db, 'ntfy', T0)
    markFailedAttempt(db, d!, 90, 'ntfy: timed out', T0 + 4 * DAY)
    expect(listDueDeliveries(db, 'ntfy', T0 + 30 * DAY)).toEqual([])
    const [n] = listNotifications(db)
    expect(n!.deliveries.map((x) => [x.channel, x.status])).toEqual([
      ['email', 'pending'],
      ['ntfy', 'failed'],
    ])
  })

  it('closes deliveries of a channel that was switched off, and prunes old messages', () => {
    const { db, send } = setup()
    send('anna')
    failDeliveriesOfOtherChannels(db, ['ntfy'])
    expect(listDueDeliveries(db, 'email', T0)).toEqual([])
    expect(listDueDeliveries(db, 'ntfy', T0)).toHaveLength(1)
    pruneNotifications(db, T0 + 91 * DAY)
    expect(listNotifications(db)).toEqual([])
  })

  it('stores recipients and refuses to edit a missing one', () => {
    const { db } = setup()
    const input = {
      name: 'Anna',
      groups: ['team-a'],
      enabled: true,
      ntfyTopic: 'x',
      email: null,
      telegramChatId: null,
    }
    const id = saveRecipientRow(db, { id: null, ...input }, T0)
    saveRecipientRow(db, { id, ...input, enabled: false }, T0)
    expect(listRecipientRows(db)).toMatchObject([{ id, groups: ['team-a'], enabled: false }])
    expect(() => saveRecipientRow(db, { id: 'nope', ...input }, T0)).toThrow('no longer exists')
  })
})
