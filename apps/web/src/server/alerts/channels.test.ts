import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { DeliveryError, isValidAddress, loadAlertChannels } from './channels'

const ALERT = {
  title: '🔴 Down: a',
  body: 'zażółć\nsecond line',
  severity: 'critical',
} as const

const closers: Array<() => void> = []
afterEach(() => closers.splice(0).forEach((close) => close()))

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(() => server.close())
  return (server.address() as AddressInfo).port
}

async function httpReceiver(status = 200) {
  const seen: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> }> = []
  const port = await listen(
    http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => (raw += c))
      req.on('end', () => {
        seen.push({
          url: req.url ?? '',
          auth: req.headers.authorization,
          body: JSON.parse(raw) as Record<string, unknown>,
        })
        res.writeHead(status).end('{}')
      })
    }),
  )
  return { url: `http://127.0.0.1:${port}`, seen }
}

/** Just enough SMTP to accept a message. */
async function smtpReceiver(rcptReply = '250 ok') {
  const seen: Array<string> = []
  const port = await listen(
    net.createServer((socket) => {
      let inData = false
      socket.write('220 test\r\n')
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        for (const line of chunk.toString().split('\r\n')) {
          if (!line) continue
          seen.push(line)
          if (inData) {
            if (line === '.') {
              inData = false
              socket.write('250 queued\r\n')
            }
          } else if (line === 'DATA') {
            inData = true
            socket.write('354 go\r\n')
          } else if (line.startsWith('RCPT')) socket.write(`${rcptReply}\r\n`)
          else if (line === 'QUIT') socket.end('221 bye\r\n')
          else socket.write('250 ok\r\n')
        }
      })
    }),
  )
  return { port: String(port), seen }
}

const channel = (env: Record<string, string>, id: string) =>
  loadAlertChannels(env).channels.find((c) => c.id === id)!

describe('loadAlertChannels', () => {
  it('has every channel off without configuration', () => {
    const set = loadAlertChannels({})
    expect(set.channels).toEqual([])
    expect(set.status.map((s) => s.state)).toEqual(['off', 'off', 'off'])
  })

  it('names the missing keys of a half-configured channel and keeps it off', () => {
    const set = loadAlertChannels({
      NTFY_URL: 'not a url',
      SMTP_HOST: 'smtp.example.com',
      SMTP_USERNAME: 'bot',
      TELEGRAM_CHAT_ID: '42',
    })
    expect(set.channels).toEqual([])
    expect(set.status.map((s) => s.missing)).toEqual([
      ['NTFY_URL'],
      ['ALERT_EMAIL_FROM', 'SMTP_PASSWORD'],
      ['TELEGRAM_BOT_TOKEN'],
    ])
  })

  it('takes the addresses of the default recipient from the environment', () => {
    const set = loadAlertChannels({
      NTFY_URL: 'https://ntfy.example.com/some-topic',
      SMTP_HOST: 'smtp.example.com',
      ALERT_EMAIL_FROM: 'mesh@example.com',
      TELEGRAM_BOT_TOKEN: '1:x',
    })
    expect(set.channels.map((c) => c.id)).toEqual(['ntfy', 'email', 'telegram'])
    expect(set.defaultAddresses).toEqual({ ntfy: 'some-topic', email: null, telegram: null })
    expect(set.ntfyServer).toBe('https://ntfy.example.com/')
  })

  it('rejects addresses that could reach somebody else', () => {
    expect(isValidAddress('ntfy', 'a/b')).toBe(false)
    expect(isValidAddress('email', 'a@example.com, b@example.com')).toBe(false)
    expect(isValidAddress('email', 'a@example.com\r\nBcc: b@example.com')).toBe(false)
    expect(isValidAddress('email', 'a@example.com')).toBe(true)
    expect(isValidAddress('telegram', '-100123')).toBe(true)
  })
})

describe('sending', () => {
  it('publishes to ntfy as JSON with sequence_id set to the delivery id', async () => {
    const { url, seen } = await httpReceiver()
    await channel(
      {
        NTFY_URL: `${url}/default-topic`,
        NTFY_TOKEN: 'tk',
        BLASTMESH_PUBLIC_URL: 'https://mesh.example.com',
      },
      'ntfy',
    ).send('other-topic', ALERT, 'dlv-abc-123')
    expect(seen).toEqual([
      {
        url: '/',
        auth: 'Bearer tk',
        body: {
          topic: 'other-topic',
          title: ALERT.title,
          message: ALERT.body,
          priority: 5,
          sequence_id: 'dlv-abc-123',
          click: 'https://mesh.example.com/alerts',
        },
      },
    ])
  })

  it('sends a Telegram message', async () => {
    const { url, seen } = await httpReceiver()
    const env = { TELEGRAM_BOT_TOKEN: '1:secret', TELEGRAM_API_URL: url }
    await channel(env, 'telegram').send('-100', { ...ALERT, severity: 'info' }, 'dlv-tg-1')
    expect(seen[0]).toMatchObject({
      url: '/bot1:secret/sendMessage',
      body: { chat_id: '-100', text: `${ALERT.title}\n\n${ALERT.body}`, disable_notification: true },
    })
    expect(seen[0]?.body).not.toHaveProperty('sequence_id')
  })

  it('sends an email with a fixed Message-ID from plain and display-name ALERT_EMAIL_FROM', async () => {
    const { port, seen } = await smtpReceiver()
    const env = {
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: port,
      SMTP_ALLOW_PLAINTEXT: 'true',
      ALERT_EMAIL_FROM: 'mesh@example.com',
    }
    await channel(env, 'email').send('ops@example.com', ALERT, 'dlv-mail-1')
    expect(seen).toContain('MAIL FROM:<mesh@example.com>')
    expect(seen).toContain('RCPT TO:<ops@example.com>')
    expect(seen).toContain('Message-ID: <dlv-mail-1@example.com>')

    seen.length = 0
    await channel(
      { ...env, ALERT_EMAIL_FROM: 'BlastMesh Alerts <mesh@alerts.example.com>' },
      'email',
    ).send('ops@example.com', ALERT, 'dlv-mail-2')
    expect(seen).toContain('Message-ID: <dlv-mail-2@alerts.example.com>')
  })

  it('insists on TLS unless plaintext is allowed', async () => {
    const { port, seen } = await smtpReceiver()
    const env = { SMTP_HOST: '127.0.0.1', SMTP_PORT: port, ALERT_EMAIL_FROM: 'mesh@example.com' }
    await expect(channel(env, 'email').send('ops@example.com', ALERT, 'dlv-tls')).rejects.toThrow(
      DeliveryError,
    )
    expect(seen.some((l) => l.startsWith('MAIL'))).toBe(false)
  })

  it('never puts addresses or credentials into errors', async () => {
    const { url } = await httpReceiver(403)
    const { port } = await smtpReceiver('550 no such user ops@example.com')
    const closed = net.createServer()
    const closedPort = await listen(closed)
    await new Promise((resolve) => closed.close(resolve))
    const env = {
      NTFY_URL: `${url}/topic-secret`,
      TELEGRAM_BOT_TOKEN: '1:token-secret',
      TELEGRAM_API_URL: `http://127.0.0.1:${closedPort}`,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: port,
      SMTP_ALLOW_PLAINTEXT: 'true',
      ALERT_EMAIL_FROM: 'mesh@example.com',
    }
    const fail = (id: string, to: string) =>
      channel(env, id)
        .send(to, ALERT, 'dlv-err')
        .then(
          () => 'sent',
          (e: Error) => e.message,
        )
    expect(await fail('ntfy', 'topic-secret')).toBe('ntfy: HTTP 403')
    expect(await fail('telegram', '42')).toBe('telegram: ECONNREFUSED')
    expect(await fail('email', 'ops@example.com')).toBe('email: EENVELOPE (SMTP 550)')
  })
})
