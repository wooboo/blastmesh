import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, type TestStore } from '@/db/test-store'
import {
  commitEvaluation,
  failDeliveriesOfOtherChannels,
  listAlertStates,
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

const opened: Array<TestStore> = []
afterEach(() => {
  while (opened.length > 0) opened.pop()!.cleanup()
})

async function setup() {
  const testStore = await createTestStore({ runSeed: false })
  opened.push(testStore)
  const { store } = testStore
  const send = (recipientId: string) =>
    commitEvaluation(
      store,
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
  return { store, send }
}

describe('alert outbox', () => {
  it('tracks each recipient and channel on its own', async () => {
    const { store, send } = await setup()
    await send('anna')
    await send('ben')
    const ntfy = await listDueDeliveries(store, 'ntfy', T0)
    expect(ntfy.map((d) => d.recipientId).sort()).toEqual(['anna', 'ben'])
    await markDelivered(store, ntfy[0]!.id, 1, T0)
    await markFailedAttempt(store, ntfy[1]!, 1, 'ntfy: HTTP 500', T0)

    expect(await listDueDeliveries(store, 'ntfy', T0)).toEqual([])
    expect(await listDueDeliveries(store, 'email', T0)).toHaveLength(2)
    expect((await listDueDeliveries(store, 'ntfy', T0 + retryDelayMs(1))).map((d) => d.id)).toEqual(
      [ntfy[1]!.id],
    )
    expect(await listIncidents(store)).toHaveLength(1)
  })

  it('backs off, then gives up after three days', async () => {
    const { store, send } = await setup()
    expect([1, 2, 3, 20].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 3_600_000])
    await send('anna')
    const [d] = await listDueDeliveries(store, 'ntfy', T0)
    await markFailedAttempt(store, d!, 90, 'ntfy: timed out', T0 + 4 * DAY)
    expect(await listDueDeliveries(store, 'ntfy', T0 + 30 * DAY)).toEqual([])
    const [n] = await listNotifications(store)
    expect(n!.deliveries.map((x) => [x.channel, x.status])).toEqual([
      ['email', 'pending'],
      ['ntfy', 'failed'],
    ])
  })

  it('closes deliveries of a channel that was switched off, and prunes old messages', async () => {
    const { store, send } = await setup()
    await send('anna')
    await failDeliveriesOfOtherChannels(store, ['ntfy'])
    expect(await listDueDeliveries(store, 'email', T0)).toEqual([])
    expect(await listDueDeliveries(store, 'ntfy', T0)).toHaveLength(1)
    await pruneNotifications(store, T0 + 91 * DAY)
    expect(await listNotifications(store)).toEqual([])
  })

  it('stores recipients and refuses to edit a missing one', async () => {
    const { store } = await setup()
    const input = {
      name: 'Anna',
      groups: ['team-a'],
      enabled: true,
      ntfyTopic: 'x',
      email: null,
      telegramChatId: null,
    }
    const id = await saveRecipientRow(store, { id: null, ...input }, T0)
    await saveRecipientRow(store, { id, ...input, enabled: false }, T0)
    expect(await listRecipientRows(store)).toMatchObject([
      { id, groups: ['team-a'], enabled: false },
    ])
    await expect(saveRecipientRow(store, { id: 'nope', ...input }, T0)).rejects.toThrow(
      'no longer exists',
    )
  })

  it('commits more than 2,730 alert states without hitting SQLite variable limits', async () => {
    const { store } = await setup()
    const iso = new Date(T0).toISOString()
    const states = Array.from({ length: 2731 }, (_, i) => ({
      key: `cmp-${i}`,
      name: `Component ${i}`,
      phase: 'firing' as const,
      severity: 'warning' as const,
      reason: 'down',
      since: iso,
      graceSince: iso,
      firedAt: iso,
      recoveringSince: null,
      suppressedBy: null,
      incidentId: 'inc-big',
      root: true,
    }))
    await commitEvaluation(
      store,
      {
        states,
        incidents: [{ id: 'inc-big', startedAt: iso, told: [] }],
        notifications: [],
      },
      T0,
    )
    expect(await listAlertStates(store)).toHaveLength(2731)
  })
})
