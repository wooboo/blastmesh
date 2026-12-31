import crypto from 'node:crypto'
import { telegramApiUrl } from './channels'

/**
 * Finds the chat ID of a person or group without anyone handling the bot token.
 * Anybody can write to a bot, so a one-time code proves which chat is the right one.
 */
export interface TelegramJoinLink {
  readonly code: string
  readonly botUsername: string
  readonly personUrl: string
  readonly groupUrl: string
  readonly expiresAt: string
}

export type TelegramJoinResult =
  | { readonly state: 'waiting' }
  | { readonly state: 'expired' }
  | {
      readonly state: 'connected'
      readonly chatId: string
      readonly chatName: string
      readonly isGroup: boolean
    }

const LINK_TTL_MS = 15 * 60_000
const REQUEST_TIMEOUT_MS = 10_000

/** Kept in memory: after a restart the admin makes a new link. */
const openCodes = new Map<string, number>()

interface TelegramChat {
  readonly id?: unknown
  readonly type?: unknown
  readonly title?: unknown
  readonly first_name?: unknown
  readonly last_name?: unknown
}

async function callTelegram(method: string): Promise<unknown> {
  const api = telegramApiUrl()
  if (!api) throw new Error('Set TELEGRAM_BOT_TOKEN on the server first.')
  let res: Response
  try {
    res = await fetch(`${api}/${method}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch {
    // The original error can quote the URL, which holds the bot token.
    throw new Error('Telegram did not answer. Try again.')
  }
  if (res.status === 401 || res.status === 404) {
    throw new Error('Telegram rejected the bot token. Check TELEGRAM_BOT_TOKEN.')
  }
  if (res.status === 409) {
    throw new Error('Another program reads the messages of this bot. Use a bot of its own for BlastMesh.')
  }
  if (!res.ok) throw new Error(`Telegram answered with HTTP ${res.status}. Try again.`)
  const body = (await res.json().catch(() => null)) as { result?: unknown } | null
  return body?.result
}

export async function createTelegramJoinLink(nowMs = Date.now()): Promise<TelegramJoinLink> {
  const me = (await callTelegram('getMe')) as { username?: unknown } | undefined
  if (typeof me?.username !== 'string') throw new Error('Telegram did not name the bot. Try again.')
  for (const [code, expiresAt] of openCodes) if (expiresAt <= nowMs) openCodes.delete(code)
  const code = crypto.randomBytes(9).toString('hex')
  openCodes.set(code, nowMs + LINK_TTL_MS)
  return {
    code,
    botUsername: me.username,
    personUrl: `https://t.me/${me.username}?start=${code}`,
    groupUrl: `https://t.me/${me.username}?startgroup=${code}`,
    expiresAt: new Date(nowMs + LINK_TTL_MS).toISOString(),
  }
}

export async function checkTelegramJoinLink(
  code: string,
  nowMs = Date.now(),
): Promise<TelegramJoinResult> {
  const expiresAt = openCodes.get(code)
  if (expiresAt === undefined || expiresAt <= nowMs) return { state: 'expired' }
  // The newest 100 messages: strangers writing to the bot cannot hide the code for long.
  const updates = await callTelegram('getUpdates?offset=-100&limit=100')
  for (const update of Array.isArray(updates) ? updates : []) {
    const message = (update as { message?: { text?: unknown; chat?: TelegramChat } }).message
    const chat = message?.chat
    // In a group Telegram sends "/start@BotName <code>".
    const sent = /^\/start(?:@\w+)?\s+(\w+)\s*$/.exec(
      typeof message?.text === 'string' ? message.text : '',
    )
    if (sent?.[1] !== code || typeof chat?.id !== 'number') continue
    openCodes.delete(code)
    const isGroup = chat.type !== 'private'
    const names = isGroup ? [chat.title] : [chat.first_name, chat.last_name]
    return {
      state: 'connected',
      chatId: String(chat.id),
      chatName: names.filter((n) => typeof n === 'string' && n).join(' ') || 'Telegram chat',
      isGroup,
    }
  }
  return { state: 'waiting' }
}
