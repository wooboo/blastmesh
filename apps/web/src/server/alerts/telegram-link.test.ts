import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkTelegramJoinLink, createTelegramJoinLink } from './telegram-link'

let server: http.Server
let updates: Array<unknown> = []
let status = 200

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
afterEach(() => {
  vi.unstubAllEnvs()
  server.close()
})

const message = (text: string, chat: Record<string, unknown>) => ({ message: { text, chat } })

describe('Telegram join link', () => {
  it('finds the private chat that sent the code and ignores everybody else', async () => {
    const link = await createTelegramJoinLink()
    expect(link.personUrl).toBe(`https://t.me/ExampleBot?start=${link.code}`)
    updates = [
      message('/start', { id: 1, type: 'private', first_name: 'Stranger' }),
      message('/start 0123456789', { id: 2, type: 'private', first_name: 'Guess' }),
    ]
    expect(await checkTelegramJoinLink(link.code)).toEqual({ state: 'waiting' })

    updates.push(message(`/start ${link.code}`, { id: 42, type: 'private', first_name: 'Ada', last_name: 'L' }))
    expect(await checkTelegramJoinLink(link.code)).toEqual({
      state: 'connected',
      chatId: '42',
      chatName: 'Ada L',
      isGroup: false,
    })
    // A code works once.
    expect(await checkTelegramJoinLink(link.code)).toEqual({ state: 'expired' })
  })

  it('finds a group the bot was added to', async () => {
    const link = await createTelegramJoinLink()
    updates = [message(`/start@ExampleBot ${link.code}`, { id: -1001, type: 'supergroup', title: 'Ops' })]
    expect(await checkTelegramJoinLink(link.code)).toEqual({
      state: 'connected',
      chatId: '-1001',
      chatName: 'Ops',
      isGroup: true,
    })
  })

  it('expires after 15 minutes and does not accept unknown codes', async () => {
    const link = await createTelegramJoinLink(0)
    updates = [message(`/start ${link.code}`, { id: 42, type: 'private' })]
    expect(await checkTelegramJoinLink(link.code, 15 * 60_000)).toEqual({ state: 'expired' })
    expect(await checkTelegramJoinLink('made-up')).toEqual({ state: 'expired' })
  })

  it('explains a missing or rejected token without quoting it', async () => {
    status = 401
    const rejected = await createTelegramJoinLink().catch((e: Error) => e.message)
    expect(rejected).toContain('rejected the bot token')
    expect(rejected).not.toContain('secret')
    vi.stubEnv('TELEGRAM_BOT_TOKEN', '')
    await expect(createTelegramJoinLink()).rejects.toThrow('Set TELEGRAM_BOT_TOKEN')
  })
})
