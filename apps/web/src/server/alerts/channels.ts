import nodemailer from 'nodemailer'
import type { AlertMessage } from '@/domain/alert-routing'

export const ALERT_CHANNELS = ['ntfy', 'email', 'telegram'] as const
export type AlertChannelId = (typeof ALERT_CHANNELS)[number]

/** Where a recipient can be reached. An ntfy topic works like a password. */
export type AlertAddresses = Readonly<Record<AlertChannelId, string | null>>

export interface AlertChannel {
  readonly id: AlertChannelId
  readonly send: (address: string, alert: AlertMessage, deliveryId: string) => Promise<void>
}

export interface AlertChannelStatus {
  readonly id: AlertChannelId
  readonly state: 'ready' | 'incomplete' | 'off'
  /** Environment variables still missing or invalid when `state` is `incomplete`. */
  readonly missing: ReadonlyArray<string>
}

export interface AlertChannelSet {
  readonly channels: ReadonlyArray<AlertChannel>
  readonly status: ReadonlyArray<AlertChannelStatus>
  /** Addresses of the default recipient. */
  readonly defaultAddresses: AlertAddresses
  /** Base URL for ntfy subscriptions, with a trailing slash. */
  readonly ntfyServer: string | null
}

/** An error whose message is safe to store and show: never an address or a credential. */
export class DeliveryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DeliveryError'
  }
}

type Env = Readonly<Record<string, string | undefined>>
const SEND_TIMEOUT_MS = 15_000
const TELEGRAM_MAX_CHARS = 4_000
const NTFY_MAX_CHARS = 3_500
// 5 rings longer and can be let through Do not disturb; 2 makes no sound.
const NTFY_PRIORITY = { critical: 5, warning: 3, info: 2 } as const

const ADDRESS_PATTERNS: Readonly<Record<AlertChannelId, RegExp>> = {
  ntfy: /^[\w-]{1,64}$/,
  // One plain address: no display names or lists.
  email: /^[^\s@,;<>"]+@[^\s@,;<>"]+$/,
  telegram: /^(-?\d{1,20}|@\w{4,64})$/,
}

export function isValidAddress(channel: AlertChannelId, address: string): boolean {
  return ADDRESS_PATTERNS[channel].test(address)
}

const read = (env: Env, key: string) => env[key]?.trim() || null

function errorCode(err: unknown): string {
  for (let e: unknown = err, i = 0; e instanceof Error && i < 4; e = e.cause, i++) {
    if (e.name === 'TimeoutError') return 'timed out'
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z0-9_]+$/.test(code)) return code
  }
  return 'connection failed'
}

async function postJson(
  label: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<void> {
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
  } catch (err) {
    // fetch errors can quote the URL, which holds the Telegram token.
    throw new DeliveryError(`${label}: ${errorCode(err)}`)
  }
  await res.body?.cancel().catch(() => {})
  if (!res.ok) throw new DeliveryError(`${label}: HTTP ${res.status}`)
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/** Splits `https://server/topic`; the topic belongs to the default recipient. */
function parseNtfyUrl(raw: string): { server: string; topic: string | null } | null {
  try {
    const url = new URL(raw)
    const topic = url.pathname.replace(/^\/+|\/+$/g, '')
    if (!/^https?:$/.test(url.protocol)) return null
    if (topic && !isValidAddress('ntfy', topic)) return null
    return { server: `${url.origin}/`, topic: topic || null }
  } catch {
    return null
  }
}

function originOf(raw: string | null): string | null {
  try {
    return raw ? new URL(raw).origin : null
  } catch {
    return null
  }
}

/** Extracts the domain part of a plain address or a `Display Name <addr@domain>` header. */
function emailDomainOf(from: string): string {
  const angle = /<([^<>]+)>\s*$/.exec(from.trim())
  const addr = (angle ? angle[1]! : from).trim()
  const at = addr.lastIndexOf('@')
  const domain = at === -1 ? '' : addr.slice(at + 1).trim()
  return /^[A-Za-z0-9.-]+$/.test(domain) && domain.length > 0 ? domain : 'blastmesh.local'
}

/** Base URL of the bot API. It contains the token: never log it or put it into an error. */
export function telegramApiUrl(env: Env = process.env): string | null {
  const token = read(env, 'TELEGRAM_BOT_TOKEN')
  const server = read(env, 'TELEGRAM_API_URL') ?? 'https://api.telegram.org'
  return token ? `${server.replace(/\/+$/, '')}/bot${token}` : null
}

/** Reads the channels from the environment. A channel is off until one of its keys is set. */
export function loadAlertChannels(env: Env = process.env): AlertChannelSet {
  const channels: Array<AlertChannel> = []
  const status: Array<AlertChannelStatus> = []
  const report = (id: AlertChannelId, used: boolean, missing: Array<string>) => {
    status.push({
      id,
      state: !used ? 'off' : missing.length > 0 ? 'incomplete' : 'ready',
      missing: used ? missing : [],
    })
    return used && missing.length === 0
  }
  const invalidAddress = (channel: AlertChannelId, key: string) => {
    const value = read(env, key)
    return value !== null && !isValidAddress(channel, value) ? [key] : []
  }

  const publicUrl =
    originOf(read(env, 'BLASTMESH_PUBLIC_URL')) ??
    originOf(read(env, 'OIDC_REDIRECT_URI'))
  const click = publicUrl ? `${publicUrl}/alerts` : null

  const ntfyUrl = read(env, 'NTFY_URL')
  const ntfy = ntfyUrl ? parseNtfyUrl(ntfyUrl) : null
  if (report('ntfy', ntfyUrl !== null, ntfy ? [] : ['NTFY_URL']) && ntfy) {
    const token = read(env, 'NTFY_TOKEN')
    channels.push({
      id: 'ntfy',
      send: (topic, alert, deliveryId) =>
        // JSON publishing keeps non-ASCII titles intact (HTTP headers would not).
        postJson('ntfy', ntfy.server, token ? { Authorization: `Bearer ${token}` } : {}, {
          topic,
          title: truncate(alert.title, 200),
          message: truncate(alert.body, NTFY_MAX_CHARS),
          priority: NTFY_PRIORITY[alert.severity],
          sequence_id: deliveryId,
          ...(click ? { click } : {}),
        }),
    })
  }

  const smtpHost = read(env, 'SMTP_HOST')
  const smtpFrom = read(env, 'ALERT_EMAIL_FROM')
  const smtpTo = read(env, 'ALERT_EMAIL_TO')
  const smtpUser = read(env, 'SMTP_USERNAME')
  const smtpPassword = read(env, 'SMTP_PASSWORD')
  const smtpMissing = [
    ...(smtpHost ? [] : ['SMTP_HOST']),
    ...(smtpFrom ? [] : ['ALERT_EMAIL_FROM']),
    ...invalidAddress('email', 'ALERT_EMAIL_TO'),
    // A username without a password (or the reverse) would only fail at send time.
    ...(smtpUser && !smtpPassword ? ['SMTP_PASSWORD'] : []),
    ...(!smtpUser && smtpPassword ? ['SMTP_USERNAME'] : []),
  ]
  const port = Number(read(env, 'SMTP_PORT') ?? '587')
  if (!Number.isInteger(port) || port < 1 || port > 65_535) smtpMissing.push('SMTP_PORT')
  const smtpUsed = [smtpHost, smtpFrom, smtpTo, smtpUser, smtpPassword].some(Boolean)
  if (report('email', smtpUsed, smtpMissing)) {
    const allowPlaintext = read(env, 'SMTP_ALLOW_PLAINTEXT') === 'true'
    const transport = nodemailer.createTransport({
      host: smtpHost!,
      port,
      secure: port === 465,
      // Ports 587 and 25: insist on STARTTLS unless a local relay opts out explicitly.
      requireTLS: port !== 465 && !allowPlaintext,
      ignoreTLS: allowPlaintext,
      ...(smtpUser ? { auth: { user: smtpUser, pass: smtpPassword! } } : {}),
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
    })
    const fromDomain = emailDomainOf(smtpFrom!)
    channels.push({
      id: 'email',
      send: async (to, alert, deliveryId) => {
        try {
          await transport.sendMail({
            from: smtpFrom!,
            to,
            messageId: `<${deliveryId}@${fromDomain}>`,
            subject: alert.title,
            text: click ? `${alert.body}\n\n${click}\n` : `${alert.body}\n`,
          })
        } catch (err) {
          const code = (err as { responseCode?: unknown }).responseCode
          throw new DeliveryError(
            `email: ${errorCode(err)}${typeof code === 'number' ? ` (SMTP ${code})` : ''}`,
          )
        }
      },
    })
  }

  const telegramApi = telegramApiUrl(env)
  const chatId = read(env, 'TELEGRAM_CHAT_ID')
  const telegramMissing = [
    ...(telegramApi ? [] : ['TELEGRAM_BOT_TOKEN']),
    ...invalidAddress('telegram', 'TELEGRAM_CHAT_ID'),
  ]
  if (report('telegram', Boolean(telegramApi || chatId), telegramMissing)) {
    channels.push({
      id: 'telegram',
      send: (chat, alert) =>
        postJson('telegram', `${telegramApi}/sendMessage`, {}, {
          chat_id: chat,
          text: truncate(
            `${alert.title}\n\n${alert.body}${click ? `\n\n${click}` : ''}`,
            TELEGRAM_MAX_CHARS,
          ),
          link_preview_options: { is_disabled: true },
          disable_notification: alert.severity === 'info',
        }),
    })
  }

  return {
    channels,
    status,
    defaultAddresses: { ntfy: ntfy?.topic ?? null, email: smtpTo, telegram: chatId },
    ntfyServer: ntfy?.server ?? null,
  }
}
