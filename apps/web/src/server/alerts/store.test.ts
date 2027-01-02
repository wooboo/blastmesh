import { afterEach, describe, expect, it } from 'vitest'
import { createTestStore, type TestStore } from '@/db/test-store'
import { startRoundTx } from '../jobs'
import {
  claimDelivery,
  commitEvaluation,
  failDeliveriesOfOtherChannels,
  listNotifications,
  listRecipientRows,
  markDelivered,
  markFailedAttempt,
  pruneNotifications,
  readAlertSnapshot,
  retryDelayMs,
  saveRecipientRow,
} from './store'

const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const DAY = 24 * 3_600_000

const opened: Array<TestStore> = []
afterEach(async () => {
  while (opened.length > 0) await opened.pop()!.cleanup()
})

async function setup() {
  let clock = T0
  const testStore = await createTestStore({ runSeed: false, now: () => clock })
  opened.push(testStore)
  const { store } = testStore
  const send = async (...recipientIds: Array<string>) => {
    const round = await store.transaction((tx) => startRoundTx(tx, store, 'alerts', 1_000))
    expect(round).not.toBeNull()
    const saved = await commitEvaluation(store, round!, {
      states: [],
      incidents: [{ id: 'inc-1', startedAt: new Date(clock).toISOString(), told: [] }],
      notifications: recipientIds.map((recipientId) => ({
        recipient: { id: recipientId, name: recipientId },
        message: { title: 't', body: 'b', severity: 'critical' },
        channels: ['ntfy', 'email'],
      })),
    })
    expect(saved).toBe(true)
    clock += 1_000
  }
  return {
    store,
    send,
    setClock: (ms: number) => {
      clock = ms
    },
    getClock: () => clock,
  }
}

describe('alert outbox', () => {
  it('tracks each recipient and channel on its own', async () => {
    const { store, send, setClock, getClock } = await setup()
    await send('anna', 'ben')

    const first = await claimDelivery(store, 'ntfy')
    const second = await claimDelivery(store, 'ntfy')
    expect(first).not.toBeNull()
    expect(second).not.toBeNull()
    expect([first!.recipientId, second!.recipientId].sort()).toEqual(['anna', 'ben'])
    expect(await claimDelivery(store, 'ntfy')).toBeNull()

    await markDelivered(store, first!.id)
    const failedAt = getClock()
    await markFailedAttempt(store, second!, 'ntfy: HTTP 500')

    expect(await claimDelivery(store, 'ntfy')).toBeNull()
    expect(await claimDelivery(store, 'email')).not.toBeNull()
    expect(await claimDelivery(store, 'email')).not.toBeNull()
    expect(await claimDelivery(store, 'email')).toBeNull()

    setClock(failedAt + retryDelayMs(1))
    const retry = await claimDelivery(store, 'ntfy')
    expect(retry?.id).toBe(second!.id)
    expect(retry?.attempts).toBe(2)

    const snapshot = await readAlertSnapshot(store)
    expect(snapshot.incidents).toHaveLength(1)
  })

  it('backs off, then gives up after three days', async () => {
    const { store, send, setClock } = await setup()
    expect([1, 2, 3, 20].map(retryDelayMs)).toEqual([30_000, 60_000, 120_000, 3_600_000])
    await send('anna')
    const d = await claimDelivery(store, 'ntfy')
    expect(d).not.toBeNull()
    setClock(T0 + 4 * DAY)
    await markFailedAttempt(store, d!, 'ntfy: timed out')
    setClock(T0 + 30 * DAY)
    expect(await claimDelivery(store, 'ntfy')).toBeNull()
    const [n] = await listNotifications(store)
    expect(n!.deliveries.map((x) => [x.channel, x.status])).toEqual([
      ['email', 'pending'],
      ['ntfy', 'failed'],
    ])
  })

  it('closes deliveries of a channel that was switched off, and prunes old messages', async () => {
    const { store, send, setClock } = await setup()
    await send('anna')
    await failDeliveriesOfOtherChannels(store, ['ntfy'])
    expect(await claimDelivery(store, 'email')).toBeNull()
    expect(await claimDelivery(store, 'ntfy')).not.toBeNull()
    setClock(T0 + 91 * DAY)
    expect(await pruneNotifications(store)).toBe(true)
    expect(await listNotifications(store)).toEqual([])
    // Second prune within 24 h does not start a new round.
    setClock(T0 + 91 * DAY + 3_600_000)
    expect(await pruneNotifications(store)).toBe(false)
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
    const id = await saveRecipientRow(store, { id: null, ...input })
    await saveRecipientRow(store, { id, ...input, enabled: false })
    expect(await listRecipientRows(store)).toMatchObject([
      { id, groups: ['team-a'], enabled: false },
    ])
    await expect(saveRecipientRow(store, { id: 'nope', ...input })).rejects.toThrow(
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
    const round = await store.transaction((tx) => startRoundTx(tx, store, 'alerts', 15_000))
    expect(round).not.toBeNull()
    expect(
      await commitEvaluation(store, round!, {
        states,
        incidents: [{ id: 'inc-big', startedAt: iso, told: [] }],
        notifications: [],
      }),
    ).toBe(true)
    const snapshot = await readAlertSnapshot(store)
    expect(snapshot.states).toHaveLength(2731)
  })
})
