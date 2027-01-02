import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { Client } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { createTempPostgresDatabase } from '../src/db/test-store'

const WEB_DIR = process.cwd()
const SERVER_ENTRY = path.resolve(WEB_DIR, '.output', 'server', 'index.mjs')
const SSR_MANIFEST = path.resolve(WEB_DIR, '.output', 'server', '_ssr', 'ssr.mjs')

const API_TOKEN = 'replica-test-api-token'
const CHECKIN_TOKEN = 'replica-test-checkin-token'
const DEV_TOKEN = 'replica-test-dev-token'
const SESSION_SECRET = 'replica-test-shared-session-secret-0123456789'
const TELEGRAM_TOKEN = '999:replica-test-tg-secret'

interface NtfyDelivery {
  readonly replica: string
  readonly topic: string
  readonly title: string
  readonly message: string
  readonly priority: number
  readonly sequence_id: string
}

interface TcpProxy {
  readonly port: number
  stop: () => Promise<void>
  start: () => Promise<void>
  close: () => Promise<void>
}

interface FakeNtfy {
  readonly port: number
  readonly url: string
  readonly received: Array<NtfyDelivery>
  setHandler: (
    fn:
      | ((delivery: NtfyDelivery, res: http.ServerResponse) => void | Promise<void>)
      | null,
  ) => void
  close: () => Promise<void>
}

interface ReplicaServer {
  readonly name: string
  readonly port: number
  readonly baseUrl: string
  readonly pid: number
  readonly child: ChildProcess
  readonly stderr: () => string
  readonly stdout: () => string
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  kill: (signal: NodeJS.Signals) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

interface SseClient {
  readonly events: Array<{ readonly event: string; readonly data: Record<string, unknown> }>
  waitFor: (
    predicate: (ev: { readonly event: string; readonly data: Record<string, unknown> }) => boolean,
    timeoutMs?: number,
    label?: string,
  ) => Promise<{ readonly event: string; readonly data: Record<string, unknown> }>
  readonly closed: Promise<void>
  close: () => void
}

async function getFreePort(): Promise<number> {
  const srv = net.createServer()
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = (srv.address() as AddressInfo).port
  await new Promise<void>((resolve) => srv.close(() => resolve()))
  return port
}

async function startTcpProxy(targetHost: string, targetPort: number): Promise<TcpProxy> {
  const sockets = new Set<net.Socket>()
  let server: net.Server | null = null
  let port = 0

  const createServer = () =>
    net.createServer((client) => {
      const upstream = net.connect(targetPort, targetHost)
      sockets.add(client)
      sockets.add(upstream)
      const cleanup = () => {
        sockets.delete(client)
        sockets.delete(upstream)
        client.destroy()
        upstream.destroy()
      }
      client.on('error', cleanup)
      upstream.on('error', cleanup)
      client.on('close', cleanup)
      upstream.on('close', cleanup)
      client.pipe(upstream)
      upstream.pipe(client)
    })

  const start = async () => {
    if (server) return
    const next = createServer()
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject)
      next.listen(port, '127.0.0.1', () => {
        next.off('error', reject)
        resolve()
      })
    })
    port = (next.address() as AddressInfo).port
    server = next
  }

  const dropConnections = () => {
    for (const sock of Array.from(sockets)) {
      sock.destroy()
    }
    sockets.clear()
  }

  const stop = async () => {
    dropConnections()
    if (!server) return
    const current = server
    server = null
    await new Promise<void>((resolve) => current.close(() => resolve()))
  }

  await start()
  return {
    get port() {
      return port
    },
    stop,
    start,
    close: stop,
  }
}

async function startFakeNtfy(replica: string): Promise<FakeNtfy> {
  const received: Array<NtfyDelivery> = []
  let handler:
    | ((delivery: NtfyDelivery, res: http.ServerResponse) => void | Promise<void>)
    | null = null

  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
    })
    req.on('end', () => {
      const body = JSON.parse(raw) as Omit<NtfyDelivery, 'replica'>
      const delivery: NtfyDelivery = { replica, ...body }
      received.push(delivery)
      if (handler) {
        void Promise.resolve(handler(delivery, res)).catch(() => {
          if (!res.writableEnded) res.writeHead(500).end('{}')
        })
      } else {
        res.writeHead(200).end('{}')
      }
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port

  return {
    port,
    url: `http://127.0.0.1:${port}/ops-default`,
    received,
    setHandler: (fn) => {
      handler = fn
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

async function startFakeTelegram() {
  const updates: Array<unknown> = []
  const server = http.createServer((req, res) => {
    const result = req.url?.includes('/getMe') ? { username: 'ReplicaTestBot' } : updates
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify({ ok: true, result }),
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}`,
    updates,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
}

function buildCleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? os.tmpdir(),
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    BLASTMESH_SEED: 'false',
    ...extra,
  }
}

async function spawnReplica(
  name: string,
  env: Record<string, string>,
): Promise<ReplicaServer> {
  const port = await getFreePort()
  const stderrChunks: Array<string> = []
  const stdoutChunks: Array<string> = []

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: WEB_DIR,
    env: buildCleanEnv({ ...env, PORT: String(port) }),
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  child.stderr.on('data', (chunk) => stderrChunks.push(String(chunk)))
  child.stdout.on('data', (chunk) => stdoutChunks.push(String(chunk)))

  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })

  const pid = child.pid!
  return {
    name,
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    pid,
    child,
    stderr: () => stderrChunks.join(''),
    stdout: () => stdoutChunks.join(''),
    exited,
    kill: async (signal) => {
      if (child.exitCode !== null || child.signalCode !== null) return exited
      try {
        process.kill(pid, signal)
      } catch {
        // Already gone
      }
      return exited
    },
  }
}

async function waitFor<T>(
  fn: () => Promise<T | null | undefined | false>,
  timeoutMs = 15_000,
  intervalMs = 100,
  label = 'condition',
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let lastErr: unknown = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value) return value
    } catch (err) {
      lastErr = err
    }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  const detail = lastErr instanceof Error ? `: ${lastErr.message}` : ''
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${detail}`)
}

async function waitHealthy(replica: ReplicaServer, timeoutMs = 20_000): Promise<void> {
  await waitFor(
    async () => {
      if (replica.child.exitCode !== null) {
        throw new Error(
          `${replica.name} exited prematurely with code ${replica.child.exitCode}\nstderr:\n${replica.stderr()}`,
        )
      }
      const res = await fetch(`${replica.baseUrl}/healthz`, {
        signal: AbortSignal.timeout(2_000),
      }).catch(() => null)
      return res?.status === 200 ? true : false
    },
    timeoutMs,
    100,
    `${replica.name} /healthz 200`,
  )
}

async function openSse(baseUrl: string): Promise<SseClient> {
  const abort = new AbortController()
  const res = await fetch(`${baseUrl}/api/v1/stream`, {
    signal: abort.signal,
    headers: { Accept: 'text/event-stream' },
  })
  if (!res.ok || !res.body) {
    throw new Error(`SSE connect failed with HTTP ${res.status}`)
  }

  const events: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = []
  const waiters: Array<() => void> = []
  const notify = () => {
    for (const fn of waiters.splice(0)) fn()
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const closed = (async () => {
    let buf = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        for (;;) {
          const sep = buf.indexOf('\n\n')
          if (sep === -1) break
          const frame = buf.slice(0, sep)
          buf = buf.slice(sep + 2)
          let event = 'message'
          let dataRaw = ''
          for (const line of frame.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) dataRaw += line.slice(5).trim()
          }
          if (!dataRaw) continue
          try {
            events.push({ event, data: JSON.parse(dataRaw) as Record<string, unknown> })
            notify()
          } catch {
            // Ignore non-JSON frames
          }
        }
      }
    } catch {
      // Closed / aborted
    }
  })()

  return {
    events,
    waitFor: async (predicate, timeoutMs = 10_000, label = 'SSE event') => {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const match = events.find(predicate)
        if (match) return match
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          throw new Error(
            `Timed out waiting for ${label}. Seen events: ${JSON.stringify(events)}`,
          )
        }
        await Promise.race([
          new Promise<void>((r) => waiters.push(r)),
          new Promise<void>((r) => setTimeout(r, Math.min(remaining, 200))),
        ])
      }
    },
    closed,
    close: () => {
      abort.abort()
      void reader.cancel().catch(() => {})
    },
  }
}

function readServerFnIds(): Record<string, string> {
  const src = fs.readFileSync(SSR_MANIFEST, 'utf8')
  const ids: Record<string, string> = {}
  const re = /"([0-9a-f]+)":\s*\{\s*functionName:\s*"(\w+)_createServerFn_handler"/g
  for (const m of src.matchAll(re)) {
    ids[m[2]!] = m[1]!
  }
  return ids
}

function encodeSerovalArg(data: Record<string, string> | undefined): string {
  if (!data) {
    return JSON.stringify({ t: { t: 10, i: 0, p: { k: [], v: [] }, o: 0 }, f: 127, m: [] })
  }
  const keys = Object.keys(data)
  const values = keys.map((k) => ({ t: 1, s: data[k]! }))
  return JSON.stringify({
    t: {
      t: 10,
      i: 0,
      p: {
        k: ['data'],
        v: [{ t: 10, i: 1, p: { k: keys, v: values }, o: 0 }],
      },
      o: 0,
    },
    f: 127,
    m: [],
  })
}

function decodeSerovalValue(node: unknown): unknown {
  if (node === null || typeof node !== 'object') return node
  const n = node as Record<string, unknown>
  switch (n.t) {
    case 0:
      return n.s
    case 1:
      return n.s
    case 2:
      if (n.s === 0) return null
      if (n.s === 1) return undefined
      if (n.s === 2) return true
      if (n.s === 3) return false
      return undefined
    case 10: {
      const p = n.p as { k: Array<string>; v: Array<unknown> }
      const out: Record<string, unknown> = {}
      for (let i = 0; i < p.k.length; i++) {
        out[p.k[i]!] = decodeSerovalValue(p.v[i])
      }
      return out
    }
    default:
      return node
  }
}

async function callServerFn(
  baseUrl: string,
  id: string,
  cookie: string,
  data?: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}/_serverFn/${id}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-tsr-serverfn': 'true',
      Origin: baseUrl,
      Cookie: cookie,
    },
    body: encodeSerovalArg(data),
  })
  const text = await res.text()
  if (!res.ok) {
    throw new Error(`ServerFn ${id} failed (${res.status}): ${text}`)
  }
  const parsed = JSON.parse(text) as Record<string, unknown>
  const decoded = ('t' in parsed ? decodeSerovalValue(parsed) : parsed) as Record<
    string,
    unknown
  >
  if ('result' in decoded && typeof decoded.result === 'object' && decoded.result !== null) {
    return decoded.result as Record<string, unknown>
  }
  return decoded
}

function buildProxyDbUrl(dbUrl: string, proxyPort: number, appName: string): string {
  const u = new URL(dbUrl)
  u.hostname = '127.0.0.1'
  u.port = String(proxyPort)
  u.searchParams.set('application_name', appName)
  return u.toString()
}

describe('two web replicas on PostgreSQL', () => {
  const adminUrl = process.env['TEST_DATABASE_URL']?.trim()
  if (!adminUrl) {
    throw new Error('TEST_DATABASE_URL is required to run test:replicas')
  }
  if (!fs.existsSync(SERVER_ENTRY)) {
    throw new Error(`Built server not found at ${SERVER_ENTRY}. Run "pnpm build" first.`)
  }

  let tempDb!: Awaited<ReturnType<typeof createTempPostgresDatabase>>
  let proxy!: TcpProxy
  let ntfyA!: FakeNtfy
  let ntfyB!: FakeNtfy
  let telegram!: Awaited<ReturnType<typeof startFakeTelegram>>
  let admin!: Client
  let replicaA!: ReplicaServer
  let replicaB!: ReplicaServer
  let serverFnIds!: Record<string, string>
  const extraProcesses: Array<ReplicaServer> = []
  const sseClients: Array<SseClient> = []

  const allReplicas = () => [replicaA, replicaB, ...extraProcesses].filter(Boolean)

  const replicaEnv = (appName: string, ntfyUrl: string): Record<string, string> => ({
    DATABASE_URL: buildProxyDbUrl(tempDb.url, proxy.port, appName),
    SESSION_SECRET,
    BLASTMESH_API_TOKEN: API_TOKEN,
    BLASTMESH_CHECKIN_TOKEN: CHECKIN_TOKEN,
    DEV_AUTH_TOKEN: DEV_TOKEN,
    DEV_AUTO_LOGIN: 'false',
    NTFY_URL: ntfyUrl,
    TELEGRAM_BOT_TOKEN: TELEGRAM_TOKEN,
    TELEGRAM_API_URL: telegram.url,
    ALERT_INTERVAL_SECONDS: '1',
    ALERT_GRACE_SECONDS: '0',
    ALERT_RECOVERY_SECONDS: '0',
    ALERT_UPDATE_SECONDS: '0',
    ALERT_REMINDER_SECONDS: '3600',
    ALERT_PROBE_STALE_SECONDS: '3600',
  })

  beforeAll(async () => {
    serverFnIds = readServerFnIds()
    tempDb = await createTempPostgresDatabase(adminUrl)
    const parsedDb = new URL(tempDb.url)
    proxy = await startTcpProxy(parsedDb.hostname, Number(parsedDb.port || '5432'))
    ntfyA = await startFakeNtfy('replica-a')
    ntfyB = await startFakeNtfy('replica-b')
    telegram = await startFakeTelegram()
    admin = new Client({ connectionString: tempDb.url })
    await admin.connect()

    replicaA = await spawnReplica('replica-a', replicaEnv('replica-a', ntfyA.url))
    replicaB = await spawnReplica('replica-b', replicaEnv('replica-b', ntfyB.url))
    await Promise.all([waitHealthy(replicaA), waitHealthy(replicaB)])
  })

  afterEach((ctx) => {
    while (sseClients.length > 0) sseClients.pop()!.close()
    if (ctx.task.result?.state === 'fail') {
      for (const r of allReplicas()) {
        console.error(`--- ${r.name} (pid ${r.pid}) stderr ---\n${r.stderr()}`)
      }
    }
  })

  afterAll(async () => {
    while (sseClients.length > 0) sseClients.pop()!.close()
    for (const r of allReplicas()) {
      const done = await Promise.race([
        r.kill('SIGTERM').then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
      ])
      if (!done) await r.kill('SIGKILL')
    }
    await admin?.end().catch(() => {})
    await telegram?.close().catch(() => {})
    await ntfyA?.close().catch(() => {})
    await ntfyB?.close().catch(() => {})
    await proxy?.close().catch(() => {})
    await tempDb?.drop().catch(() => {})
  })

  const api = (replica: ReplicaServer, p: string, init?: RequestInit) =>
    fetch(`${replica.baseUrl}${p}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${API_TOKEN}`,
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })

  it('accepts 100 simultaneous check-ins through both replicas without losing any result', async () => {
    const customFields: Record<string, number> = {}
    for (let i = 0; i < 100; i++) {
      customFields[`checkin.job_${i}.max_age_minutes`] = 60
    }
    const createRes = await api(replicaA, '/api/v1/nodes', {
      method: 'POST',
      body: JSON.stringify({
        slug: 'checkin-batch',
        name: 'Checkin Batch',
        team: 'Platform',
        description: '',
        tier: 1,
        tags: [],
        customFields,
      }),
    })
    expect(createRes.status).toBe(200)

    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) => {
        const target = i % 2 === 0 ? replicaA : replicaB
        return fetch(`${target.baseUrl}/api/v1/nodes/checkin-batch/checkin?job=job_${i}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${CHECKIN_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ status: 'ok', durationSeconds: i }),
        })
      }),
    )
    expect(responses.every((r) => r.status === 200)).toBe(true)

    const nodeRes = await api(replicaB, '/api/v1/nodes/checkin-batch')
    expect(nodeRes.status).toBe(200)
    const node = (await nodeRes.json()) as { customFields: Record<string, unknown> }
    for (let i = 0; i < 100; i++) {
      expect(node.customFields[`checkin.job_${i}.last_status`]).toBe('ok')
      expect(node.customFields[`checkin.job_${i}.duration_seconds`]).toBe(i)
    }
  })

  it('shares sessions and one-time Telegram codes across replicas', async () => {
    const loginRes = await fetch(`${replicaA.baseUrl}/api/auth/dev-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: DEV_TOKEN, role: 'admin' }),
    })
    expect(loginRes.status).toBe(200)
    const setCookies = loginRes.headers.getSetCookie()
    const sessionCookie = setCookies
      .map((c) => c.split(';')[0]!)
      .find((c) => c.startsWith('blastmesh_session='))
    expect(sessionCookie).toBeTruthy()

    // Session cookie issued by replica A authorizes admin API calls on replica B.
    const createdWithCookie = await fetch(`${replicaB.baseUrl}/api/v1/nodes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie!,
      },
      body: JSON.stringify({
        slug: 'cookie-verified-node',
        name: 'Cookie Verified',
        team: 'Platform',
        description: '',
        tier: 1,
        tags: [],
        customFields: {},
      }),
    })
    expect(createdWithCookie.status).toBe(200)

    // Create a Telegram code on replica A, verify & consume it on replica B.
    const createId = serverFnIds['createTelegramJoinLinkFn']
    const checkId = serverFnIds['checkTelegramJoinLinkFn']
    expect(createId).toBeTruthy()
    expect(checkId).toBeTruthy()

    const link = await callServerFn(replicaA.baseUrl, createId!, sessionCookie!)
    expect(link.botUsername).toBe('ReplicaTestBot')
    const code = String(link.code)
    expect(code.length).toBeGreaterThan(8)

    expect(await callServerFn(replicaB.baseUrl, checkId!, sessionCookie!, { code })).toEqual({
      state: 'waiting',
    })

    telegram.updates.push({
      message: {
        text: `/start ${code}`,
        chat: { id: 9001, type: 'private', first_name: 'Alice' },
      },
    })

    expect(await callServerFn(replicaB.baseUrl, checkId!, sessionCookie!, { code })).toEqual({
      state: 'connected',
      chatId: '9001',
      chatName: 'Alice',
      isGroup: false,
    })
    // Single-use across both replicas.
    expect(await callServerFn(replicaA.baseUrl, checkId!, sessionCookie!, { code })).toEqual({
      state: 'expired',
    })
  })

  it('propagates live updates across replicas, survives a database outage without restarting, and recovers live updates', async () => {
    const pidA = replicaA.pid
    const pidB = replicaB.pid

    // Wait until replica B's LISTEN connection is active.
    await waitFor(
      async () => {
        const { rows } = await admin.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND application_name = 'replica-b' AND query ILIKE 'LISTEN%'`,
          [tempDb.dbName],
        )
        return rows.length === 1
      },
      10_000,
      100,
      'replica-b LISTEN connection',
    )

    const sseB = await openSse(replicaB.baseUrl)
    sseClients.push(sseB)
    await sseB.waitFor((e) => e.event === 'connected', 5_000, 'initial connected frame')

    // Change on replica A reaches replica B's browser stream.
    const patch1 = await api(replicaA, '/api/v1/nodes/cookie-verified-node', {
      method: 'PATCH',
      body: JSON.stringify({ customFields: { liveStep: 'before-outage' } }),
    })
    expect(patch1.status).toBe(200)

    await sseB.waitFor(
      (e) =>
        e.event === 'mesh.updated' &&
        Array.isArray(e.data.componentSlugs) &&
        e.data.componentSlugs.includes('cookie-verified-node'),
      5_000,
      'cross-replica mesh.updated before outage',
    )

    // Cut all database connections and refuse new ones (DB outage).
    const beforeOutage = sseB.events.length
    await proxy.stop()

    // During outage: /healthz is 503 and /livez is 200 on both replicas.
    for (const r of [replicaA, replicaB]) {
      const [health, live] = await Promise.all([
        fetch(`${r.baseUrl}/healthz`),
        fetch(`${r.baseUrl}/livez`),
      ])
      expect(health.status).toBe(503)
      expect(live.status).toBe(200)
    }

    // Restore DB connectivity: both recover without restarting and SSE reconnects.
    await proxy.start()
    await Promise.all([waitHealthy(replicaA), waitHealthy(replicaB)])
    expect(replicaA.pid).toBe(pidA)
    expect(replicaB.pid).toBe(pidB)

    await waitFor(
      async () =>
        sseB.events
          .slice(beforeOutage)
          .some((e) => e.event === 'mesh.updated' && e.data.reason === 'live-updates:connected'),
      10_000,
      50,
      'live-updates:connected after outage',
    )

    // New mutation on replica A again reaches replica B's browser stream.
    const countBefore = sseB.events.length
    const patch2 = await api(replicaA, '/api/v1/nodes/cookie-verified-node', {
      method: 'PATCH',
      body: JSON.stringify({ customFields: { liveStep: 'after-outage' } }),
    })
    expect(patch2.status).toBe(200)

    await waitFor(
      async () =>
        sseB.events
          .slice(countBefore)
          .some(
            (e) =>
              e.event === 'mesh.updated' &&
              Array.isArray(e.data.componentSlugs) &&
              e.data.componentSlugs.includes('cookie-verified-node'),
          ),
      5_000,
      50,
      'cross-replica mesh.updated after outage',
    )
    sseB.close()

    // A replica started while the database is down still brings up its listener once the database returns.
    await proxy.stop()
    const lateReplica = await spawnReplica(
      'replica-late',
      replicaEnv('replica-late', ntfyB.url),
    )
    extraProcesses.push(lateReplica)
    await waitFor(
      async () => {
        const res = await fetch(`${lateReplica.baseUrl}/livez`).catch(() => null)
        return res?.status === 200
      },
      10_000,
      100,
      'replica-late /livez 200 while DB is down',
    )
    expect((await fetch(`${lateReplica.baseUrl}/healthz`)).status).toBe(503)

    await proxy.start()
    await Promise.all([waitHealthy(replicaA), waitHealthy(replicaB), waitHealthy(lateReplica)])
    await waitFor(
      async () => {
        const { rows } = await admin.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = $1 AND application_name = 'replica-late' AND query ILIKE 'LISTEN%'`,
          [tempDb.dbName],
        )
        return rows.length === 1
      },
      10_000,
      100,
      'replica-late LISTEN connection after DB comes up',
    )
    const sseLate = await openSse(lateReplica.baseUrl)
    sseClients.push(sseLate)
    await sseLate.waitFor((e) => e.event === 'connected', 5_000, 'replica-late SSE connected')
    const patch3 = await api(replicaA, '/api/v1/nodes/cookie-verified-node', {
      method: 'PATCH',
      body: JSON.stringify({ customFields: { liveStep: 'after-late-start' } }),
    })
    expect(patch3.status).toBe(200)
    await sseLate.waitFor(
      (e) =>
        e.event === 'mesh.updated' &&
        Array.isArray(e.data.componentSlugs) &&
        e.data.componentSlugs.includes('cookie-verified-node'),
      5_000,
      'replica-late cross-replica event',
    )
    sseLate.close()
    const lateExit = await lateReplica.kill('SIGTERM')
    expect(lateExit).toEqual({ code: 0, signal: null })
  })

  it('delivers every alert once even when the evaluator is killed, and repeats with the same sequence_id when a sender is killed before marking', async () => {
    const createDownComponent = async (
      replica: ReplicaServer,
      slug: string,
      name: string,
      ownerGroup?: string,
    ) => {
      const created = await api(replica, '/api/v1/nodes', {
        method: 'POST',
        body: JSON.stringify({
          slug,
          name,
          team: 'Core',
          description: '',
          tier: 1,
          tags: [],
          customFields: {},
        }),
      })
      expect(created.status).toBe(200)
      if (ownerGroup) {
        await admin.query(`UPDATE components SET owner_group = $1 WHERE slug = $2`, [
          ownerGroup,
          slug,
        ])
      }
      const probe = await api(replica, `/api/v1/nodes/${slug}/probe-status`, {
        method: 'POST',
        body: JSON.stringify({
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
        }),
      })
      expect(probe.status).toBe(200)
    }

    // Add two separate recipients so we get distinct deliveries we can assert individually.
    const nowIso = new Date().toISOString()
    await admin.query(
      `INSERT INTO alert_recipients (id, name, groups, enabled, ntfy_topic, email, telegram_chat_id, created_at, updated_at)
       VALUES
         ('rcp-alpha', 'Alpha Team', '["grp-alpha"]'::jsonb, true, 'topic-alpha', null, null, $1, $1),
         ('rcp-beta',  'Beta Team',  '["grp-beta"]'::jsonb,  true, 'topic-beta',  null, null, $1, $1)`,
      [nowIso],
    )

    // --- Part 1: deterministic evaluator kill ---
    // Hold ACCESS EXCLUSIVE on alert_states so whichever replica claims the next alert round blocks
    // after claiming background_jobs and before committing evaluation.
    const locker = new Client({ connectionString: tempDb.url })
    await locker.connect()
    let killedEvalName = ''
    try {
      const { rows: pidRows } = await locker.query<{ pid: number }>(
        `SELECT pg_backend_pid() AS pid`,
      )
      const lockerPid = pidRows[0]!.pid

      await locker.query('BEGIN')
      await locker.query('LOCK TABLE alert_states IN ACCESS EXCLUSIVE MODE')

      // If the prior DB outage left an alerts round unfinished, expire its 60 s lease so a replica
      // starts a new round right away and blocks deterministically on alert_states.
      await admin.query(
        `UPDATE background_jobs
         SET started_at = to_char(now() at time zone 'UTC' - interval '2 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         WHERE name = 'alerts'`,
      )

      // Mark two components down while the evaluator is blocked from finishing.
      await createDownComponent(replicaA, 'eval-alpha', 'Eval Alpha', 'grp-alpha')
      await createDownComponent(replicaB, 'eval-beta', 'Eval Beta', 'grp-beta')

      // Wait until one replica is actively blocked by our locker on alert_states.
      const blocked = await waitFor(
        async () => {
          const { rows } = await admin.query<{ application_name: string }>(
            `SELECT application_name FROM pg_stat_activity
             WHERE datname = $1
               AND application_name IN ('replica-a', 'replica-b')
               AND $2 = ANY(pg_blocking_pids(pid))`,
            [tempDb.dbName, lockerPid],
          )
          return rows[0]?.application_name ?? null
        },
        10_000,
        50,
        'an evaluating replica blocked on alert_states lock',
      )

      const { rows: jobRows } = await admin.query<{ finished: boolean }>(
        `SELECT finished FROM background_jobs WHERE name = 'alerts'`,
      )
      expect(jobRows[0]?.finished).toBe(false)

      killedEvalName = blocked
      const victim = blocked === 'replica-a' ? replicaA : replicaB
      await victim.kill('SIGKILL')
    } finally {
      await locker.query('ROLLBACK').catch(() => {})
      await locker.end().catch(() => {})
    }

    // Expire the 60 s round lease immediately so the surviving replica takes over.
    await admin.query(
      `UPDATE background_jobs
       SET started_at = to_char(now() at time zone 'UTC' - interval '2 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       WHERE name = 'alerts'`,
    )

    // Wait for both alpha and beta alerts to be delivered.
    await waitFor(
      async () => {
        const all = [...ntfyA.received, ...ntfyB.received]
        return (
          all.some((m) => m.topic === 'topic-alpha') &&
          all.some((m) => m.topic === 'topic-beta')
        )
      },
      15_000,
      100,
      'alpha and beta alerts delivered after evaluator kill',
    )

    // Wait until no pending deliveries remain.
    await waitFor(
      async () => {
        const { rows } = await admin.query<{ n: string }>(
          `SELECT count(*) AS n FROM alert_deliveries WHERE status <> 'sent'`,
        )
        return Number(rows[0]!.n) === 0
      },
      10_000,
      100,
      'all eval-phase deliveries marked sent',
    )

    // Respawn the killed replica so both replicas participate in the sender kill test.
    if (killedEvalName === 'replica-a') {
      replicaA = await spawnReplica('replica-a', replicaEnv('replica-a', ntfyA.url))
      await waitHealthy(replicaA)
    } else {
      replicaB = await spawnReplica('replica-b', replicaEnv('replica-b', ntfyB.url))
      await waitHealthy(replicaB)
    }

    // --- Part 2: deterministic sender kill between sending and marking ---
    await admin.query(
      `INSERT INTO alert_recipients (id, name, groups, enabled, ntfy_topic, email, telegram_chat_id, created_at, updated_at)
       VALUES ('rcp-gamma', 'Gamma Team', '["grp-gamma"]'::jsonb, true, 'topic-gamma', null, null, $1, $1)`,
      [nowIso],
    )

    let senderKillDone!: () => void
    const senderKilled = new Promise<void>((resolve) => {
      senderKillDone = resolve
    })
    let killedSenderOnce = false
    let killedSenderSeqId = ''

    const makeKillHandler =
      (replicaGetter: () => ReplicaServer) =>
      async (delivery: NtfyDelivery, res: http.ServerResponse) => {
        if (delivery.topic === 'topic-gamma' && !killedSenderOnce) {
          killedSenderOnce = true
          killedSenderSeqId = delivery.sequence_id
          // Kill the replica BEFORE answering so it cannot mark the delivery as sent.
          await replicaGetter().kill('SIGKILL')
          res.destroy()
          senderKillDone()
          return
        }
        res.writeHead(200).end('{}')
      }

    ntfyA.setHandler(makeKillHandler(() => replicaA))
    ntfyB.setHandler(makeKillHandler(() => replicaB))

    await createDownComponent(replicaA, 'sender-gamma', 'Sender Gamma', 'grp-gamma')

    await Promise.race([
      senderKilled,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out waiting for sender kill')), 15_000),
      ),
    ])
    expect(killedSenderSeqId).toBeTruthy()

    // Expire the 120 s delivery claim lease immediately so the surviving replica re-claims and sends.
    await admin.query(
      `UPDATE alert_deliveries
       SET claimed_until = to_char(now() at time zone 'UTC' - interval '5 minutes', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
       WHERE status = 'pending'`,
    )

    // Wait until every delivery is marked sent.
    await waitFor(
      async () => {
        const { rows } = await admin.query<{ n: string }>(
          `SELECT count(*) AS n FROM alert_deliveries WHERE status <> 'sent'`,
        )
        return Number(rows[0]!.n) === 0
      },
      15_000,
      100,
      'all deliveries marked sent after sender kill',
    )

    const allDeliveries = [...ntfyA.received, ...ntfyB.received]
    const bySeq = new Map<string, Array<NtfyDelivery>>()
    for (const d of allDeliveries) {
      expect(d.sequence_id).toBeTruthy()
      const list = bySeq.get(d.sequence_id) ?? []
      list.push(d)
      bySeq.set(d.sequence_id, list)
    }

    // Killed sender's message arrived exactly twice with one sequence_id and identical text.
    const gammaMsgs = bySeq.get(killedSenderSeqId) ?? []
    expect(gammaMsgs).toHaveLength(2)
    expect(gammaMsgs[0]!.title).toBe(gammaMsgs[1]!.title)
    expect(gammaMsgs[0]!.message).toBe(gammaMsgs[1]!.message)
    expect(new Set(gammaMsgs.map((m) => m.replica)).size).toBe(2)

    // Every other alert came exactly once.
    const alphaMsgs = allDeliveries.filter((d) => d.topic === 'topic-alpha')
    const betaMsgs = allDeliveries.filter((d) => d.topic === 'topic-beta')
    expect(alphaMsgs).toHaveLength(1)
    expect(betaMsgs).toHaveLength(1)
    for (const [seqId, msgs] of bySeq) {
      if (seqId === killedSenderSeqId) expect(msgs).toHaveLength(2)
      else expect(msgs).toHaveLength(1)
    }
  })

  it('exits cleanly with code 0 on SIGTERM with an open browser stream and flushes the last checks on both PostgreSQL and SQLite', async () => {
    // 1. PostgreSQL: pick whichever replica is still running.
    const isAlive = (r: ReplicaServer) => r.child.exitCode === null && r.child.signalCode === null
    const survivor = isAlive(replicaA) ? replicaA : replicaB
    expect(isAlive(survivor)).toBe(true)

    const pgSse = await openSse(survivor.baseUrl)
    sseClients.push(pgSse)
    await pgSse.waitFor((e) => e.event === 'connected', 5_000, 'PG SSE connected')

    const pgProbe = await api(survivor, '/api/v1/nodes/checkin-batch/probe-status', {
      method: 'POST',
      body: JSON.stringify({
        statusTag: 'probe.status.up',
        managedTags: ['probe.status.up', 'probe.status.down'],
        autoCreateTag: {
          name: 'Probe Up',
          description: 'Healthy',
          color: '#16a34a',
          lineWidth: null,
          lineStyle: null,
        },
        customFields: { 'probe.result.latency_ms': 7777 },
      }),
    })
    expect(pgProbe.status).toBe(200)

    const pgExit = await survivor.kill('SIGTERM')
    expect(pgExit).toEqual({ code: 0, signal: null })
    await pgSse.closed

    const { rows: pgCheckRows } = await admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM checks WHERE value = 7777`,
    )
    expect(Number(pgCheckRows[0]!.n)).toBe(1)

    // 2. SQLite: spawn a built server, open SSE, send a check, SIGTERM -> exits 0 with check flushed.
    const sqliteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-sqlite-shutdown-'))
    const sqlitePath = path.join(sqliteDir, 'blastmesh.db')
    try {
      const sqliteSrv = await spawnReplica('sqlite-srv', {
        DATABASE_PATH: sqlitePath,
        BLASTMESH_API_TOKEN: API_TOKEN,
        ALERTS_ENABLED: 'false',
      })
      extraProcesses.push(sqliteSrv)
      await waitHealthy(sqliteSrv)

      const createRes = await api(sqliteSrv, '/api/v1/nodes', {
        method: 'POST',
        body: JSON.stringify({
          slug: 'sqlite-node',
          name: 'SQLite Node',
          team: 'Core',
          description: '',
          tier: 1,
          tags: [],
          customFields: {},
        }),
      })
      expect(createRes.status).toBe(200)

      const sqliteSse = await openSse(sqliteSrv.baseUrl)
      sseClients.push(sqliteSse)
      await sqliteSse.waitFor((e) => e.event === 'connected', 5_000, 'SQLite SSE connected')

      const sqliteProbe = await api(sqliteSrv, '/api/v1/nodes/sqlite-node/probe-status', {
        method: 'POST',
        body: JSON.stringify({
          statusTag: 'probe.status.up',
          managedTags: ['probe.status.up', 'probe.status.down'],
          autoCreateTag: {
            name: 'Probe Up',
            description: 'Healthy',
            color: '#16a34a',
            lineWidth: null,
            lineStyle: null,
          },
          customFields: { 'probe.result.latency_ms': 8888 },
        }),
      })
      expect(sqliteProbe.status).toBe(200)

      const sqliteExit = await sqliteSrv.kill('SIGTERM')
      expect(sqliteExit).toEqual({ code: 0, signal: null })
      await sqliteSse.closed

      // Verify WAL was folded into the single database file and the last check is present.
      const copyPath = path.join(sqliteDir, 'copy.db')
      fs.copyFileSync(sqlitePath, copyPath)
      const db = new Database(copyPath, { readonly: true })
      try {
        const row = db.prepare('SELECT count(*) AS n FROM checks WHERE value = 8888').get() as {
          n: number
        }
        expect(row.n).toBe(1)
      } finally {
        db.close()
      }
    } finally {
      fs.rmSync(sqliteDir, { recursive: true, force: true })
    }
  })
})
