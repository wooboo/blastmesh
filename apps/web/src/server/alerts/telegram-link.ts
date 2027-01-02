import crypto from 'node:crypto'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { Store } from '@/db/client'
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

export async function createTelegramJoinLink(store: Store): Promise<TelegramJoinLink> {
  const me = (await callTelegram('getMe')) as { username?: unknown } | undefined
  if (typeof me?.username !== 'string') throw new Error('Telegram did not name the bot. Try again.')
  const code = crypto.randomBytes(9).toString('hex')
  const expiresAt = await store.transaction(async (tx) => {
    const nowMs = await store.dialect.now(tx)
    const nowIso = new Date(nowMs).toISOString()
    const nextExpiresAt = new Date(nowMs + LINK_TTL_MS).toISOString()
    await tx.delete(store.t.telegramCodes).where(lte(store.t.telegramCodes.expiresAt, nowIso))
    await tx.insert(store.t.telegramCodes).values({ code, expiresAt: nextExpiresAt })
    return nextExpiresAt
  })
  return {
    code,
    botUsername: me.username,
    personUrl: `https://t.me/${me.username}?start=${code}`,
    groupUrl: `https://t.me/${me.username}?startgroup=${code}`,
    expiresAt,
  }
}

export async function checkTelegramJoinLink(
  store: Store,
  code: string,
): Promise<TelegramJoinResult> {
  const { db, t } = store
  const [row] = await db
    .select({ expiresAt: t.telegramCodes.expiresAt })
    .from(t.telegramCodes)
    .where(eq(t.telegramCodes.code, code))
  const nowIso = new Date(await store.dialect.now(db)).toISOString()
  if (!row || row.expiresAt <= nowIso) return { state: 'expired' }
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
    const consumed = await store.transaction(async (tx) => {
      const checkNowIso = new Date(await store.dialect.now(tx)).toISOString()
      const deleted = await tx
        .delete(t.telegramCodes)
        .where(and(eq(t.telegramCodes.code, code), gt(t.telegramCodes.expiresAt, checkNowIso)))
        .returning({ code: t.telegramCodes.code })
      return deleted.length > 0
    })
    if (!consumed) return { state: 'expired' }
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
