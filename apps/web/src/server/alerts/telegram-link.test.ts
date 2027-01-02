import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createStorePair, createTestStore } from '@/db/test-store'
import { checkTelegramJoinLink, createTelegramJoinLink } from './telegram-link'

let server: http.Server
let updates: Array<unknown> = []
let status = 200
const cleanups: Array<() => Promise<void>> = []

beforeEach(async () => {
  updates = []
  status = 200
  server = http.createServer((req, res) => {
    const result = req.url?.includes('/getMe') ? { username: 'ExampleBot' } : updates
    res.writeHead(status).end(JSON.stringify({ ok: status === 200, result }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  vi.stubEnv('TELEGRAM_API_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('TELEGRAM_BOT_TOKEN', '123:secret')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  server.close()
  while (cleanups.length > 0) await cleanups.pop()!()
})

const message = (text: string, chat: Record<string, unknown>) => ({ message: { text, chat } })

describe('Telegram join link', () => {
  it('finds the private chat that sent the code and ignores everybody else', async () => {
    const testStore = await createTestStore()
    cleanups.push(testStore.cleanup)
    const { store } = testStore

    const link = await createTelegramJoinLink(store)
    expect(link.personUrl).toBe(`https://t.me/ExampleBot?start=${link.code}`)
    updates = [
      message('/start', { id: 1, type: 'private', first_name: 'Stranger' }),
      message('/start 0123456789', { id: 2, type: 'private', first_name: 'Guess' }),
    ]
    expect(await checkTelegramJoinLink(store, link.code)).toEqual({ state: 'waiting' })

    updates.push(
      message(`/start ${link.code}`, { id: 42, type: 'private', first_name: 'Ada', last_name: 'L' }),
    )
    expect(await checkTelegramJoinLink(store, link.code)).toEqual({
      state: 'connected',
      chatId: '42',
      chatName: 'Ada L',
      isGroup: false,
    })
    // A code works once and is removed from the database once used.
    expect(await checkTelegramJoinLink(store, link.code)).toEqual({ state: 'expired' })
    expect(await store.db.select().from(store.t.telegramCodes)).toEqual([])
  })

  it('finds a group the bot was added to', async () => {
    const testStore = await createTestStore()
    cleanups.push(testStore.cleanup)
    const { store } = testStore

    const link = await createTelegramJoinLink(store)
    updates = [
      message(`/start@ExampleBot ${link.code}`, { id: -1001, type: 'supergroup', title: 'Ops' }),
    ]
    expect(await checkTelegramJoinLink(store, link.code)).toEqual({
      state: 'connected',
      chatId: '-1001',
      chatName: 'Ops',
      isGroup: true,
    })
  })

  it('works across two stores: made on one, checked and consumed on the other', async () => {
    let clock = Date.parse('2030-01-01T00:00:00.000Z')
    const pair = await createStorePair(() => clock)
    cleanups.push(pair.cleanup)

    const link = await createTelegramJoinLink(pair.storeA)
    expect(await checkTelegramJoinLink(pair.storeB, link.code)).toEqual({ state: 'waiting' })

    updates = [
      message(`/start ${link.code}`, { id: 77, type: 'private', first_name: 'Grace' }),
    ]
    expect(await checkTelegramJoinLink(pair.storeB, link.code)).toEqual({
      state: 'connected',
      chatId: '77',
      chatName: 'Grace',
      isGroup: false,
    })
    // Already consumed on storeB, so storeA sees it as expired too.
    expect(await checkTelegramJoinLink(pair.storeA, link.code)).toEqual({ state: 'expired' })
    expect(await checkTelegramJoinLink(pair.storeB, link.code)).toEqual({ state: 'expired' })
  })

  it('expires after 15 minutes using the database clock, deletes expired codes when making a new one, and rejects unknown codes', async () => {
    let clock = Date.parse('2030-01-01T00:00:00.000Z')
    const testStore = await createTestStore({ now: () => clock })
    cleanups.push(testStore.cleanup)
    const { store } = testStore

    const first = await createTelegramJoinLink(store)
    updates = [message(`/start ${first.code}`, { id: 42, type: 'private' })]

    clock += 15 * 60_000
    expect(await checkTelegramJoinLink(store, first.code)).toEqual({ state: 'expired' })
    expect(await checkTelegramJoinLink(store, 'made-up')).toEqual({ state: 'expired' })

    // Creating a new link deletes the expired code.
    const second = await createTelegramJoinLink(store)
    const rows = await store.db.select().from(store.t.telegramCodes)
    expect(rows.map((r) => r.code)).toEqual([second.code])
  })

  it('explains a missing or rejected token without quoting it', async () => {
    const testStore = await createTestStore()
    cleanups.push(testStore.cleanup)
    const { store } = testStore

    status = 401
    const rejected = await createTelegramJoinLink(store).catch((e: Error) => e.message)
    expect(rejected).toContain('rejected the bot token')
    expect(rejected).not.toContain('secret')
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '')
    await expect(createTelegramJoinLink(store)).rejects.toThrow('Set TELEGRAM_BOT_TOKEN')
  })
})
