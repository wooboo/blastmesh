import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { Effect, Layer } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '@/db/client'
import { createStorePair } from '@/db/test-store'
import { DEFAULT_RECIPIENT_ID } from '@/domain/alert-routing'
import type { SessionUser } from '@/domain/schema'
import { healthzResponse } from '@/routes/healthz'
import { livezResponse } from '@/routes/livez'
import { finishRoundTx, ROUND_LEASE_MS, startRoundTx } from '../jobs'
import { subscribeMeshEvents, type MeshRealtimeEvent } from '../realtime'
import { BlastMeshRepo, makeRepo } from '../repo'
import { BlastMeshService, BlastMeshServiceLive } from '../service'
import { loadAlertChannels } from './channels'
import {
  ALERTS_JOB,
  deliverChannel,
  deliverDue,
  describeEngine,
  evaluateAlertRound,
  loadAlertConfig,
  sendTestNotification,
  tick,
  type AlertConfig,
  type RunService,
} from './engine'
import {
  claimDelivery,
  commitEvaluation,
  createNotification,
  DELIVERY_CLAIM_MS,
  listNotifications,
  markDelivered,
  markFailedAttempt,
  markUndeliverable,
  readAlertSnapshot,
  saveRecipientRow,
} from './store'

const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const DAY = 24 * 3_600_000

const admin: SessionUser = {
  sub: 'u-admin',
  name: 'Admin',
  email: 'admin@example.com',
  role: 'admin',
  groups: ['blastmesh-admins'],
  authMode: 'oidc',
}

interface NtfyPayload {
  readonly topic: string
  readonly title: string
  readonly message: string
  readonly priority: number
}

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
  // The engine keeps the channels it read from the environment.
  delete (globalThis as Record<string, unknown>)['__blastmesh_alert_engine__']
  delete (globalThis as Record<string, unknown>)['__blastmesh_store_promise__']
})

/** Makes `getStore()` answer with this store. */
function useStore(store: Store): void {
  const slot = { promise: Promise.resolve(store) }
  ;(globalThis as Record<string, unknown>)['__blastmesh_store_promise__'] = slot
}

function saveEnv(...keys: Array<string>): void {
  const saved = keys.map((k) => [k, process.env[k]] as const)
  cleanups.push(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
}

async function startFakeNtfy(
  handler?: (
    payload: NtfyPayload,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ) => void | Promise<void>,
) {
  const received: Array<NtfyPayload> = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const payload = JSON.parse(raw) as NtfyPayload
      received.push(payload)
      if (handler) {
        void Promise.resolve(handler(payload, req, res)).catch(() => {
          if (!res.writableEnded) res.writeHead(500).end('{}')
        })
      } else {
        res.writeHead(200).end('{}')
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  )
  const port = (server.address() as AddressInfo).port
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    topicUrl: (topic: string) => `http://127.0.0.1:${port}/${topic}`,
    received,
  }
}

async function openPairedStores(getClock: () => number) {
  const pair = await createStorePair(getClock)
  cleanups.push(pair.cleanup)
  return pair
}

function makeRunService(store: Store): RunService {
  const layer = BlastMeshServiceLive.pipe(
    Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(store))),
  )
  return (effect) => Effect.runPromise(effect.pipe(Effect.provide(layer)))
}

function testConfig(overrides?: Partial<AlertConfig>): AlertConfig {
  const base = loadAlertConfig({
    ALERTS_ENABLED: 'true',
    ALERT_INTERVAL_SECONDS: '15',
    ALERT_GRACE_SECONDS: '60',
    ALERT_RECOVERY_SECONDS: '30',
    ALERT_UPDATE_SECONDS: '0',
    ALERT_REMINDER_SECONDS: '3600',
    ALERT_PROBE_STALE_SECONDS: '3600',
  })
  return { ...base, ...overrides }
}

async function createDownNode(
  runService: RunService,
  slug: string,
  name: string,
  graphSlug = 'default',
) {
  return runService(
    Effect.gen(function* () {
      const svc = yield* BlastMeshService
      const created = yield* svc.createNodeForApi(admin, {
        slug,
        name,
        team: 'Core',
        description: '',
        tier: 1,
        tags: [],
        customFields: {},
        graphSlug,
      })
      yield* svc.applyNodeProbeStatus(admin, {
        slug,
        statusTag: 'probe.status.down',
        managedTags: ['probe.status.up', 'probe.status.down'],
        autoCreateTag: {
          name: 'Probe Down',
          description: 'Down',
          color: '#dc2626',
          lineWidth: null,
          lineStyle: null,
        },
        customFields: {},
        graphSlug,
      })
      return created
    }),
  )
}

async function setNodeUp(runService: RunService, slug: string, graphSlug = 'default') {
  return runService(
    Effect.gen(function* () {
      const svc = yield* BlastMeshService
      yield* svc.applyNodeProbeStatus(admin, {
        slug,
        statusTag: 'probe.status.up',
        managedTags: ['probe.status.up', 'probe.status.down'],
        autoCreateTag: {
          name: 'Probe Up',
          description: 'Healthy',
          color: '#16a34a',
          lineWidth: null,
          lineStyle: null,
        },
        customFields: {},
        graphSlug,
      })
    }),
  )
}

describe('claimed job rounds and claimed deliveries', () => {
  it('two engines ticking together across several rounds evaluate once, create once, and deliver once', async () => {
    saveEnv('NTFY_URL')
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)
    const runA = makeRunService(storeA)
    const runB = makeRunService(storeB)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')

    const config = testConfig()
    const channels = loadAlertChannels(process.env)
    const ntfyChannel = channels.channels.find((c) => c.id === 'ntfy')!

    await createDownNode(runA, 'api-gw', 'API Gateway')

    const tickBoth = async () => {
      const results = await Promise.all([
        evaluateAlertRound(storeA, config, runA),
        evaluateAlertRound(storeB, config, runB),
      ])
      // A staggered tick right after (within the same interval) must not start a second round.
      const staggered = await evaluateAlertRound(storeB, config, runB)
      expect(staggered).toBe(false)
      await Promise.all([deliverChannel(storeA, ntfyChannel), deliverChannel(storeB, ntfyChannel)])
      return results
    }

    // Round 1 (T0): node is pending in grace period.
    const r1 = await tickBoth()
    expect(r1.filter(Boolean)).toHaveLength(1)
    expect(ntfy.received).toHaveLength(0)

    // Round 2 (T0 + 30s): still in grace period (60s).
    clock = T0 + 30_000
    const r2 = await tickBoth()
    expect(r2.filter(Boolean)).toHaveLength(1)
    expect(ntfy.received).toHaveLength(0)

    // Round 3 (T0 + 60s): grace period elapsed -> fires once!
    clock = T0 + 60_000
    const r3 = await tickBoth()
    expect(r3.filter(Boolean)).toHaveLength(1)
    expect(ntfy.received).toHaveLength(1)
    expect(ntfy.received[0]!.topic).toBe('ops-default')

    // Round 4 (T0 + 75s): node recovers -> enters recovering.
    await setNodeUp(runB, 'api-gw')
    clock = T0 + 75_000
    const r4 = await tickBoth()
    expect(r4.filter(Boolean)).toHaveLength(1)
    expect(ntfy.received).toHaveLength(1)

    // Round 5 (T0 + 105s): recovery period (30s) elapsed -> recovery message sent once!
    clock = T0 + 105_000
    const r5 = await tickBoth()
    expect(r5.filter(Boolean)).toHaveLength(1)
    expect(ntfy.received).toHaveLength(2)

    const [job] = await storeA.db
      .select()
      .from(storeA.t.backgroundJobs)
      .where(eq(storeA.t.backgroundJobs.name, ALERTS_JOB))
    expect(job?.run).toBe(5)
    expect(await listNotifications(storeA)).toHaveLength(2)
  })

  it('a late round taken over after 60 s saves no states, incidents, or messages and publishes nothing', async () => {
    saveEnv('NTFY_URL')
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)
    const runA = makeRunService(storeA)
    const runB = makeRunService(storeB)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')

    const config = testConfig({ timing: { ...testConfig().timing, graceMs: 0 } })
    await createDownNode(runA, 'billing', 'Billing')

    let enteredA!: () => void
    const aEntered = new Promise<void>((r) => {
      enteredA = r
    })
    let releaseA!: () => void
    const aGate = new Promise<void>((r) => {
      releaseA = r
    })

    // Engine A reads the down graph at T0, then stalls before committing.
    const stalledRunA: RunService = async (effect) => {
      const result = await runA(effect)
      enteredA()
      await aGate
      return result
    }

    const promiseA = evaluateAlertRound(storeA, config, stalledRunA)
    await aEntered

    // Meanwhile Billing recovers and Engine B takes over after 60 s.
    await setNodeUp(runB, 'billing')
    clock = T0 + ROUND_LEASE_MS
    expect(await evaluateAlertRound(storeB, config, runB)).toBe(true)

    // Listen for realtime events only while late Engine A tries to commit.
    const events: Array<MeshRealtimeEvent> = []
    const unsub = subscribeMeshEvents((e) => events.push(e))
    cleanups.push(unsub)

    releaseA()
    expect(await promiseA).toBe(false)

    const snapshot = await readAlertSnapshot(storeA)
    expect(snapshot.states).toEqual([])
    expect(snapshot.incidents).toEqual([])
    expect(await listNotifications(storeA)).toEqual([])
    expect(events.filter((e) => e.reason === 'alerts:changed')).toEqual([])
  })

  it('takes over an unfinished round at 60 s (not before), retries failed evaluation at normal interval, and recovers on clock set back', async () => {
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)
    const config = testConfig({ intervalMs: 15_000 })

    // 3a. Unfinished round: not taken over at 59.999 s, taken over at 60 s.
    const r1 = await storeA.transaction((tx) => startRoundTx(tx, storeA, ALERTS_JOB, 15_000))
    expect(r1?.run).toBe(1)
    clock = T0 + ROUND_LEASE_MS - 1
    expect(
      await storeB.transaction((tx) => startRoundTx(tx, storeB, ALERTS_JOB, 15_000)),
    ).toBeNull()
    clock = T0 + ROUND_LEASE_MS
    const r2 = await storeB.transaction((tx) => startRoundTx(tx, storeB, ALERTS_JOB, 15_000))
    expect(r2?.run).toBe(2)
    expect(await storeB.transaction((tx) => finishRoundTx(tx, storeB, r2!))).toBe(true)

    // 3b. Failed evaluation releases the round so it retries after 0.9 * interval (13.5 s), not 60 s.
    const failAt = T0 + 120_000
    clock = failAt
    await expect(
      evaluateAlertRound(storeA, config, async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    clock = failAt + Math.floor(config.intervalMs * 0.9) - 1
    expect(await evaluateAlertRound(storeB, config, makeRunService(storeB))).toBe(false)

    clock = failAt + Math.floor(config.intervalMs * 0.9)
    expect(await evaluateAlertRound(storeB, config, makeRunService(storeB))).toBe(true)

    // A failing releaseRound must not mask the original evaluation error.
    const maskAt = failAt + 30_000
    clock = maskAt
    let txCalls = 0
    const flakyReleaseStore: Store = {
      ...storeA,
      transaction: (f) => {
        txCalls++
        if (txCalls === 2) return Promise.reject(new Error('release failed'))
        return storeA.transaction(f)
      },
    }
    await expect(
      evaluateAlertRound(flakyReleaseStore, config, async () => {
        throw new Error('original error')
      }),
    ).rejects.toThrow('original error')

    // 3c. Clock set back: > 60 s in the past lets the round start right away.
    const beforeJump = maskAt + ROUND_LEASE_MS
    clock = beforeJump
    const rFinished = await storeA.transaction(async (tx) => {
      const r = await startRoundTx(tx, storeA, ALERTS_JOB, 15_000)
      if (r) await finishRoundTx(tx, storeA, r)
      return r
    })
    expect(rFinished).not.toBeNull()

    clock = beforeJump - 60_000
    expect(
      await storeB.transaction((tx) => startRoundTx(tx, storeB, ALERTS_JOB, 15_000)),
    ).toBeNull()

    clock = beforeJump - 60_001
    const rAfterBack = await storeB.transaction((tx) =>
      startRoundTx(tx, storeB, ALERTS_JOB, 15_000),
    )
    expect(rAfterBack).not.toBeNull()
    expect(rAfterBack!.run).toBe(rFinished!.run + 1)
  })

  it('a disappeared sender holds its claim for 2 min, then another sender claims and sends it with attempts counted', async () => {
    saveEnv('NTFY_URL')
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')
    const ntfyChannel = loadAlertChannels(process.env).channels.find((c) => c.id === 'ntfy')!

    const notifId = await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Down', body: 'db is down', severity: 'critical' },
      channels: ['ntfy'],
    })

    // Sender A claims and disappears without marking.
    const claimed = await claimDelivery(storeA, 'ntfy')
    expect(claimed?.attempts).toBe(1)

    // Before 2 min, Sender B cannot claim it.
    clock = T0 + DELIVERY_CLAIM_MS - 1
    expect(await claimDelivery(storeB, 'ntfy')).toBeNull()

    // At 2 min, Sender B claims and sends it; attempts is 2.
    clock = T0 + DELIVERY_CLAIM_MS
    await deliverChannel(storeB, ntfyChannel)

    expect(ntfy.received).toHaveLength(1)
    expect(ntfy.received[0]!.title).toBe('Down')
    const [notif] = await listNotifications(storeA)
    expect(notif?.id).toBe(notifId)
    expect(notif?.deliveries[0]).toMatchObject({
      channel: 'ntfy',
      status: 'sent',
      attempts: 2,
      lastError: null,
    })

    // Clock set back: a claim further in the future than claim + 60 s counts as expired.
    clock = T0 + 10 * 60_000
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Clock back', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    clock = T0 + 15 * 60_000
    const claimedLate = await claimDelivery(storeA, 'ntfy')
    expect(claimedLate?.attempts).toBe(1)

    // 60 s back is still within slack; 60.001 s back expires the claim.
    clock = T0 + 14 * 60_000
    expect(await claimDelivery(storeB, 'ntfy')).toBeNull()
    clock = T0 + 14 * 60_000 - 1
    const reclaimed = await claimDelivery(storeB, 'ntfy')
    expect(reclaimed?.id).toBe(claimedLate!.id)
    expect(reclaimed?.attempts).toBe(2)
  })

  it('late success after another sender claimed always wins; late failure and other failure change nothing', async () => {
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)

    // 5a. Sender A claims, Sender B takes over after 2 min, A succeeds late, B fails afterwards.
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'First', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    const claimA = await claimDelivery(storeA, 'ntfy')
    expect(claimA?.attempts).toBe(1)

    clock = T0 + DELIVERY_CLAIM_MS
    const claimB = await claimDelivery(storeB, 'ntfy')
    expect(claimB?.attempts).toBe(2)

    await markDelivered(storeA, claimA!.id)
    await markFailedAttempt(storeB, claimB!, 'ntfy: HTTP 500')

    const [first] = await listNotifications(storeA)
    expect(first?.deliveries[0]).toMatchObject({
      status: 'sent',
      attempts: 2,
      lastError: null,
    })
    clock = T0 + 10 * DELIVERY_CLAIM_MS
    expect(await claimDelivery(storeA, 'ntfy')).toBeNull()

    // 5b. Late success even after another sender marked it permanently failed.
    const n2Id = await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Second', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    const c2A = await claimDelivery(storeA, 'ntfy')
    clock += 4 * DAY
    const c2B = await claimDelivery(storeB, 'ntfy')
    await markFailedAttempt(storeB, c2B!, 'ntfy: HTTP 503')
    const beforeLateSuccess = (await listNotifications(storeA)).find((n) => n.id === n2Id)!
    expect(beforeLateSuccess.deliveries[0]!.status).toBe('failed')

    await markDelivered(storeA, c2A!.id)
    const afterLateSuccess = (await listNotifications(storeA)).find((n) => n.id === n2Id)!
    expect(afterLateSuccess.deliveries[0]).toMatchObject({
      status: 'sent',
      lastError: null,
    })

    // 5c. Late failure from Sender A does not disturb Sender B's active claim.
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Third', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    const c3A = await claimDelivery(storeA, 'ntfy')
    clock += DELIVERY_CLAIM_MS
    const c3B = await claimDelivery(storeB, 'ntfy')
    expect(c3B?.attempts).toBe(2)

    await markFailedAttempt(storeA, c3A!, 'ntfy: timed out')
    await markUndeliverable(storeA, c3A!, 'ntfy: gone')

    const [raw3] = await storeA.db
      .select()
      .from(storeA.t.alertDeliveries)
      .where(eq(storeA.t.alertDeliveries.id, c3B!.id))
    expect(raw3).toMatchObject({
      status: 'pending',
      attempts: 2,
      lastError: null,
      claimedUntil: new Date(clock + DELIVERY_CLAIM_MS).toISOString(),
    })

    // Valid markUndeliverable restores attempts to what it was before the claim.
    await markUndeliverable(storeB, c3B!, 'ntfy: no address')
    const [raw3After] = await storeA.db
      .select()
      .from(storeA.t.alertDeliveries)
      .where(eq(storeA.t.alertDeliveries.id, c3B!.id))
    expect(raw3After).toMatchObject({
      status: 'failed',
      attempts: 1,
      claimedUntil: null,
      lastError: 'ntfy: no address',
    })
  })

  it('keeps per-recipient order with two concurrent senders, orders one round, isolates failing recipients, and lets newer messages pass failed ones', async () => {
    saveEnv('NTFY_URL')
    let clock = T0
    const { storeA, storeB } = await openPairedStores(() => clock)

    let failAnna = false
    const inFlightByTopic = new Map<string, number>()
    let maxConcurrentForOneTopic = 0
    const ntfy = await startFakeNtfy(async (payload, _req, res) => {
      const active = (inFlightByTopic.get(payload.topic) ?? 0) + 1
      inFlightByTopic.set(payload.topic, active)
      maxConcurrentForOneTopic = Math.max(maxConcurrentForOneTopic, active)
      // Delay the first message slightly so a second concurrent sender would overtake if allowed.
      await new Promise((r) => setTimeout(r, payload.title === 'm1' ? 30 : 5))
      inFlightByTopic.set(payload.topic, (inFlightByTopic.get(payload.topic) ?? 1) - 1)
      if (failAnna && payload.topic === 'topic-anna') {
        res.writeHead(500).end('{}')
        return
      }
      res.writeHead(200).end('{}')
    })
    process.env.NTFY_URL = ntfy.topicUrl('topic-default')
    const ntfyChannel = loadAlertChannels(process.env).channels.find((c) => c.id === 'ntfy')!

    const annaId = await saveRecipientRow(storeA, {
      id: null,
      name: 'Anna',
      groups: ['g-a'],
      enabled: true,
      ntfyTopic: 'topic-anna',
      email: null,
      telegramChatId: null,
    })
    const benId = await saveRecipientRow(storeA, {
      id: null,
      name: 'Ben',
      groups: ['g-b'],
      enabled: true,
      ntfyTopic: 'topic-ben',
      email: null,
      telegramChatId: null,
    })

    // 6a. Five messages for Anna created in ONE round: must go out strictly in order even with two senders.
    const round = await storeA.transaction((tx) => startRoundTx(tx, storeA, ALERTS_JOB, 15_000))
    const titles = ['m1', 'm2', 'm3', 'm4', 'm5']
    expect(
      await commitEvaluation(storeA, round!, {
        states: [],
        incidents: [],
        notifications: titles.map((title) => ({
          recipient: { id: annaId, name: 'Anna' },
          message: { title, body: title, severity: 'warning' as const },
          channels: ['ntfy' as const],
        })),
      }),
    ).toBe(true)

    await Promise.all([deliverChannel(storeA, ntfyChannel), deliverChannel(storeB, ntfyChannel)])
    expect(ntfy.received.map((m) => m.title)).toEqual(titles)
    expect(maxConcurrentForOneTopic).toBe(1)
    const listed = await listNotifications(storeA)
    expect(listed.map((n) => n.title)).toEqual([...titles].reverse())
    expect(listed.map((n) => Date.parse(n.createdAt))).toEqual([
      T0 + 4,
      T0 + 3,
      T0 + 2,
      T0 + 1,
      T0,
    ])

    // 6b. Failing Anna does not hold up Ben in the same run.
    ntfy.received.length = 0
    failAnna = true
    clock = T0 + 10_000
    await createNotification(storeA, 'alert', {
      recipient: { id: annaId, name: 'Anna' },
      message: { title: 'anna-old-fail', body: 'b', severity: 'warning' },
      channels: ['ntfy'],
    })
    clock = T0 + 10_001
    await createNotification(storeA, 'alert', {
      recipient: { id: annaId, name: 'Anna' },
      message: { title: 'anna-new', body: 'b', severity: 'warning' },
      channels: ['ntfy'],
    })
    clock = T0 + 10_002
    await createNotification(storeA, 'alert', {
      recipient: { id: benId, name: 'Ben' },
      message: { title: 'ben-ok', body: 'b', severity: 'warning' },
      channels: ['ntfy'],
    })

    await deliverChannel(storeA, ntfyChannel)
    // Anna's first attempt failed (skipping anna-new in this run), Ben still succeeded.
    expect(ntfy.received.map((m) => m.title)).toEqual(['anna-old-fail', 'ben-ok'])

    // 6c. On the next run, Anna's failed older message (waiting for 30 s retry) does NOT block anna-new.
    ntfy.received.length = 0
    failAnna = false
    await deliverChannel(storeB, ntfyChannel)
    expect(ntfy.received.map((m) => m.title)).toEqual(['anna-new'])

    // 6d. A recipient created while deliverChannel is mid-loop is loaded after claiming, not dropped.
    ntfy.received.length = 0
    let addedDynamic = false
    const dynamicChannel = {
      id: 'ntfy' as const,
      send: async (
        address: string,
        alert: { title: string; body: string; severity: 'critical' | 'warning' | 'info' },
        deliveryId: string,
      ) => {
        if (!addedDynamic) {
          addedDynamic = true
          const carolId = await saveRecipientRow(storeA, {
            id: null,
            name: 'Carol',
            groups: ['g-c'],
            enabled: true,
            ntfyTopic: 'topic-carol',
            email: null,
            telegramChatId: null,
          })
          await createNotification(storeA, 'alert', {
            recipient: { id: carolId, name: 'Carol' },
            message: { title: 'carol-mid-run', body: 'b', severity: 'info' },
            channels: ['ntfy'],
          })
        }
        await ntfyChannel.send(address, alert, deliveryId)
      },
    }
    clock = T0 + 20_000
    await createNotification(storeA, 'alert', {
      recipient: { id: benId, name: 'Ben' },
      message: { title: 'ben-trigger', body: 'b', severity: 'info' },
      channels: ['ntfy'],
    })
    await deliverChannel(storeA, dynamicChannel)
    expect(ntfy.received.map((m) => [m.topic, m.title])).toEqual([
      ['topic-ben', 'ben-trigger'],
      ['topic-carol', 'carol-mid-run'],
    ])
  })

  it('filters out a graph deleted between listing graphs and snapshotting during evaluation', async () => {
    saveEnv('NTFY_URL')
    let clock = T0
    const { storeA } = await openPairedStores(() => clock)
    const baseRun = makeRunService(storeA)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')

    const config = testConfig({ timing: { ...testConfig().timing, graceMs: 0 } })
    await createDownNode(baseRun, 'core-db', 'Core DB', 'default')
    const extra = await baseRun(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createGraph(admin, { name: 'Extra', slug: 'extra', description: '' })
      }),
    )

    // Intercept the service so that `extra` is deleted after `listGraphs()` returns both graphs
    // and before `getMeshSnapshot(null, 'extra')` runs (which falls back to `default`).
    // Changing `core-db` to up right before that fallback exposes any unfiltered duplicate snapshot:
    // without the filter, evaluateAlerts sees `core-db` twice (down then up) and drops its cause.
    const raceRun: RunService = (effect) => {
      const realLayer = BlastMeshServiceLive.pipe(
        Layer.provide(Layer.succeed(BlastMeshRepo, makeRepo(storeA))),
      )
      const wrappedLayer = Layer.effect(
        BlastMeshService,
        Effect.gen(function* () {
          const svc = yield* BlastMeshService
          let deleted = false
          return {
            ...svc,
            getMeshSnapshot: (user, slug, nowMs) =>
              Effect.gen(function* () {
                if (slug === 'extra' && !deleted) {
                  deleted = true
                  yield* svc.deleteGraph(admin, extra.id)
                  yield* svc.applyNodeProbeStatus(admin, {
                    slug: 'core-db',
                    statusTag: 'probe.status.up',
                    managedTags: ['probe.status.up', 'probe.status.down'],
                    autoCreateTag: {
                      name: 'Probe Up',
                      description: 'Healthy',
                      color: '#16a34a',
                      lineWidth: null,
                      lineStyle: null,
                    },
                    customFields: {},
                    graphSlug: 'default',
                  })
                }
                return yield* svc.getMeshSnapshot(user, slug, nowMs)
              }),
          }
        }),
      ).pipe(Layer.provide(realLayer))
      return Effect.runPromise(effect.pipe(Effect.provide(wrappedLayer)))
    }

    expect(await evaluateAlertRound(storeA, config, raceRun)).toBe(true)
    const snapshot = await readAlertSnapshot(storeA)
    expect(snapshot.states).toHaveLength(1)
    expect(snapshot.states[0]!.name).toBe('Core DB')
    expect(await listNotifications(storeA)).toHaveLength(1)
  })

  it('test notification reports each channel while another run of one channel is in progress and another channel fails', async () => {
    saveEnv('NTFY_URL', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_API_URL', 'TELEGRAM_CHAT_ID')
    let clock = T0
    const { storeA } = await openPairedStores(() => clock)

    let firstNtfyStarted!: () => void
    const ntfyInProgress = new Promise<void>((r) => {
      firstNtfyStarted = r
    })
    let releaseFirstNtfy!: () => void
    const firstNtfyGate = new Promise<void>((r) => {
      releaseFirstNtfy = r
    })

    let ntfyCalls = 0
    const ntfy = await startFakeNtfy(async (_payload, _req, res) => {
      ntfyCalls++
      if (ntfyCalls === 1) {
        firstNtfyStarted()
        await firstNtfyGate
      }
      res.writeHead(200).end('{}')
    })

    // Local fake Telegram server that always fails with HTTP 502.
    let telegramFailed!: () => void
    const telegramAnswered = new Promise<void>((r) => {
      telegramFailed = r
    })
    const failingTg = http.createServer((_req, res) => {
      telegramFailed()
      res.writeHead(502).end('{}')
    })
    await new Promise<void>((resolve) => failingTg.listen(0, '127.0.0.1', resolve))
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          failingTg.close(() => resolve())
          failingTg.closeAllConnections()
        }),
    )
    const tgPort = (failingTg.address() as AddressInfo).port

    process.env.NTFY_URL = ntfy.topicUrl('ops-default')
    process.env.TELEGRAM_BOT_TOKEN = '1:test-token'
    process.env.TELEGRAM_API_URL = `http://127.0.0.1:${tgPort}`
    process.env.TELEGRAM_CHAT_ID = '12345'

    useStore(storeA)

    // Start an ongoing delivery on ntfy that blocks on the first message.
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Slow earlier alert', body: 'body', severity: 'info' },
      channels: ['ntfy'],
    })
    const ongoingDelivery = deliverDue(storeA)
    await ntfyInProgress

    // While ntfy is mid-run, trigger sendTestNotification for both ntfy and failing telegram.
    const testPromise = sendTestNotification(DEFAULT_RECIPIENT_ID, 'critical')
    await telegramAnswered
    releaseFirstNtfy()

    const [result] = await Promise.all([testPromise, ongoingDelivery])
    expect(result.kind).toBe('test')
    expect(result.deliveries).toEqual([
      expect.objectContaining({
        channel: 'ntfy',
        status: 'sent',
        lastError: null,
        deliveredAt: expect.any(String),
      }),
      expect.objectContaining({
        channel: 'telegram',
        status: 'pending',
        lastError: 'telegram: HTTP 502',
        deliveredAt: null,
      }),
    ])
    expect(ntfy.received.map((m) => m.title)).toContain('🔔 Test: Critical')
  })

  it('sends a test message that a run in progress passes over', async () => {
    saveEnv('NTFY_URL')
    const { storeA } = await openPairedStores(() => T0)
    useStore(storeA)
    let benStarted!: () => void
    const benWaits = new Promise<void>((r) => {
      benStarted = r
    })
    let releaseBen!: () => void
    const benGate = new Promise<void>((r) => {
      releaseBen = r
    })
    const ntfy = await startFakeNtfy(async (payload, _req, res) => {
      if (payload.topic === 'ben') {
        benStarted()
        await benGate
      }
      res.writeHead(payload.title === 'Refused' ? 500 : 200).end('{}')
    })
    process.env.NTFY_URL = ntfy.topicUrl('anna')
    const row = { name: 'Ben', groups: [], enabled: true, ntfyTopic: 'ben', email: null }
    const benId = await saveRecipientRow(storeA, { ...row, id: null, telegramChatId: null })
    for (const [id, title] of [
      [DEFAULT_RECIPIENT_ID, 'Refused'],
      [benId, 'Slow'],
    ] as const) {
      await createNotification(storeA, 'alert', {
        recipient: { id, name: id },
        message: { title, body: 'body', severity: 'info' },
        channels: ['ntfy'],
      })
    }
    // After the refusal this run sends nothing more to the default recipient.
    const run = deliverDue(storeA)
    await benWaits
    const test = sendTestNotification(DEFAULT_RECIPIENT_ID, 'info')
    while ((await listNotifications(storeA)).length < 3) await Promise.resolve()
    releaseBen()
    await run
    expect((await test).deliveries).toMatchObject([{ channel: 'ntfy', status: 'sent' }])
  })

  it('sends waiting messages also when the evaluation fails', async () => {
    saveEnv('NTFY_URL')
    const { storeA } = await openPairedStores(() => T0)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Waiting', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    let failed = false
    useStore({
      ...storeA,
      transaction: (f) => {
        if (failed) return storeA.transaction(f)
        failed = true
        return Promise.reject(new Error('evaluation failed'))
      },
    })
    await tick(testConfig())
    expect(failed).toBe(true)
    await vi.waitFor(async () => {
      const [sent] = await listNotifications(storeA)
      expect(sent?.deliveries[0]?.status).toBe('sent')
    })
  })

  it('gives up on an attempt before its claim ends', async () => {
    let clock = T0
    const { storeA } = await openPairedStores(() => clock)
    await createNotification(storeA, 'alert', {
      recipient: { id: DEFAULT_RECIPIENT_ID, name: 'Default' },
      message: { title: 'Hangs', body: 'body', severity: 'warning' },
      channels: ['ntfy'],
    })
    saveEnv('NTFY_URL')
    process.env.NTFY_URL = 'http://127.0.0.1:9/ops-default'
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    cleanups.push(() => void vi.useRealTimers())

    let onSending!: () => void
    const sending = new Promise<void>((r) => {
      onSending = r
    })
    const run = deliverChannel(storeA, {
      id: 'ntfy',
      send: () => {
        onSending()
        return new Promise(() => {})
      },
    })
    await sending
    const beforeClaimEnds = DELIVERY_CLAIM_MS - 20_000
    clock += beforeClaimEnds
    vi.advanceTimersByTime(beforeClaimEnds)
    vi.useRealTimers()
    await run

    const [hung] = await listNotifications(storeA)
    expect(hung?.deliveries[0]).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: 'ntfy: timed out',
    })
  })

  it('tells from the last round of any process whether the engine works', () => {
    const config = testConfig({ intervalMs: 15_000 }) // Stalls after 120 s.
    const last = new Date(T0).toISOString()
    const status = (succeededAt: string | null, nowMs: number, uptimeMs: number | null) =>
      describeEngine(config, succeededAt, nowMs, uptimeMs).status
    expect(status(null, T0, 120_000)).toBe('starting')
    expect(status(null, T0, 120_001)).toBe('stalled')
    expect(status(null, T0, null)).toBe('stalled')
    expect(status(last, T0 + 120_000, null)).toBe('ok')
    // The last round was before a long stop.
    expect(status(last, T0 + 120_001, 1_000)).toBe('starting')
    expect(status(last, T0 + 120_001, 120_001)).toBe('stalled')
    expect(describeEngine({ ...config, intervalMs: 60_000 }, last, T0 + 240_000, null)).toEqual({
      status: 'ok',
      lastEvaluatedAt: last,
    })
  })

  it('answers /healthz with the round of another process, and 503 without one or a database', async () => {
    saveEnv('ALERTS_ENABLED')
    delete process.env.ALERTS_ENABLED
    const { storeA, storeB } = await openPairedStores(() => T0)
    const health = async () => {
      const res = await healthzResponse()
      return [res.status, ((await res.json()) as { alerts: unknown }).alerts]
    }
    useStore(storeA)
    expect(await health()).toEqual([503, { status: 'stalled', lastEvaluatedAt: null }])

    expect(await evaluateAlertRound(storeB, testConfig(), makeRunService(storeB))).toBe(true)
    expect(await health()).toEqual([
      200,
      { status: 'ok', lastEvaluatedAt: new Date(T0).toISOString() },
    ])

    useStore({
      ...storeA,
      dialect: { ...storeA.dialect, now: () => Promise.reject(new Error('unavailable')) },
    })
    expect(await health()).toEqual([503, { status: 'unknown', lastEvaluatedAt: null }])

    process.env.ALERTS_ENABLED = 'false'
    expect(await health()).toEqual([200, { status: 'disabled', lastEvaluatedAt: null }])

    // /livez answers 200 without touching the database even when the store is unusable.
    const liveRes = livezResponse()
    expect(liveRes.status).toBe(200)
    expect(await liveRes.json()).toEqual({ status: 'ok' })
  })

  it('evaluates tag schedules with the round database time rather than the local clock', async () => {
    saveEnv('NTFY_URL')
    // T0 is in 2030, far from wall-clock Date.now().
    let clock = T0
    const { storeA } = await openPairedStores(() => clock)
    const runA = makeRunService(storeA)
    const ntfy = await startFakeNtfy()
    process.env.NTFY_URL = ntfy.topicUrl('ops-default')

    const config = testConfig({ timing: { ...testConfig().timing, graceMs: 0 } })
    const comp = await runA(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createNodeForApi(admin, {
          slug: 'sched-db',
          name: 'Scheduled DB',
          team: 'Core',
          description: '',
          tier: 1,
          tags: [],
          customFields: {},
          graphSlug: 'default',
        })
      }),
    )
    const alertTag = await runA(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        return yield* svc.createTag(admin, {
          scope: 'node',
          slug: 'scheduled-alert',
          name: 'Scheduled alert',
          description: '',
          color: '#dc2626',
          lineWidth: null,
          lineStyle: null,
          animationType: null,
          computedRule: null,
          alertLevel: 'critical',
        })
      }),
    )
    // Active at T0 (2030), not at wall-clock Date.now().
    await runA(
      Effect.gen(function* () {
        const svc = yield* BlastMeshService
        yield* svc.createTagSchedule(admin, {
          componentId: comp.id,
          tagId: alertTag.id,
          title: 'Scheduled critical tag',
          description: '',
          startsAt: new Date(T0 - 60_000).toISOString(),
          endsAt: new Date(T0 + 60_000).toISOString(),
          externalRef: null,
        })
      }),
    )

    // At T0, the scheduled alert tag is active via getMeshSnapshot(..., round.nowMs) and fires.
    expect(await evaluateAlertRound(storeA, config, runA)).toBe(true)
    expect(await listNotifications(storeA)).toHaveLength(1)
  })
})
