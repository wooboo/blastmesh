import { execFile } from 'node:child_process'
import net from 'node:net'
import { promisify } from 'node:util'
import type {
  BlastMeshNode,
  ReportProbeStatusPayload,
} from '@blastmesh/sdk'
import type { ProbeMethod } from './config.js'

const execFileAsync = promisify(execFile)

export type ProbeStatus = 'up' | 'degraded' | 'down'
export type ProbeKind = 'http' | 'icmp' | 'tcp'

export interface NodeProbeTarget {
  readonly node: BlastMeshNode
  readonly kind: ProbeKind
  readonly target: string
  readonly host: string | null
  readonly port: number | null
  readonly expectedStatus: number | null
  readonly timeoutOverrideMs: number | null
}

export interface ProbeOutcome {
  readonly kind: ProbeKind
  readonly status: ProbeStatus
  readonly httpStatus: number | null
  readonly latencyMs: number
  readonly error: string | null
  readonly attempts: number
  readonly checkedAt: string
}

export interface ProbeTargetOptions {
  readonly method: ProbeMethod
  readonly timeoutMs: number
  readonly degradedMs: number
  readonly retries: number
  readonly expectedStatus?: number | null
  readonly fetchImpl?: typeof fetch
  readonly pingImpl?: (
    host: string,
    timeoutMs: number,
  ) => Promise<{ readonly ok: boolean; readonly latencyMs: number; readonly error: string | null }>
}

const VALID_HOST_RE = /^[a-zA-Z0-9.:-]+$/

function isValidHost(host: string): boolean {
  return host.length > 0 && host.length <= 253 && VALID_HOST_RE.test(host) && !host.startsWith('-')
}

function parseEndpointSpec(raw: string): {
  readonly kind: ProbeKind
  readonly target: string
  readonly host: string | null
  readonly port: number | null
} | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (/^(ping|icmp):\/\//i.test(trimmed)) {
    const host = trimmed.replace(/^(ping|icmp):\/\//i, '').split('/')[0]?.trim() ?? ''
    if (!isValidHost(host)) return null
    return { kind: 'icmp', target: `ping://${host}`, host, port: null }
  }

  if (/^tcp:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const port = Number(parsed.port)
      if (!isValidHost(parsed.hostname) || !Number.isInteger(port) || port < 1 || port > 65535) {
        return null
      }
      return {
        kind: 'tcp',
        target: `tcp://${parsed.hostname}:${port}`,
        host: parsed.hostname,
        port,
      }
    } catch {
      return null
    }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }
  return { kind: 'http', target: parsed.href, host: parsed.hostname, port: null }
}

export interface ExtractTargetFields {
  readonly httpUrlField?: string
  readonly icmpHostField?: string
  readonly tcpAddressField?: string
  readonly endpointField?: string
  readonly pingField?: string
}

function parseTcpAddress(raw: string): {
  readonly kind: 'tcp'
  readonly target: string
  readonly host: string
  readonly port: number
} | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const normalized = /^tcp:\/\//i.test(trimmed) ? trimmed : `tcp://${trimmed}`
  const spec = parseEndpointSpec(normalized)
  if (!spec || spec.kind !== 'tcp' || !spec.host || !spec.port) return null
  return { kind: 'tcp', target: spec.target, host: spec.host, port: spec.port }
}

export function extractNodeProbeTarget(
  node: BlastMeshNode,
  endpointFieldOrOpts: string | ExtractTargetFields = 'endpoint',
  pingFieldLegacy = 'ping_host',
): NodeProbeTarget | null {
  // These report their own status; probing would overwrite it.
  if (node.customFields['checkin.max_age_minutes'] !== undefined) return null

  const opts: Required<ExtractTargetFields> =
    typeof endpointFieldOrOpts === 'string'
      ? {
          httpUrlField: 'probe.http.url',
          icmpHostField: 'probe.icmp.host',
          tcpAddressField: 'probe.tcp.address',
          endpointField: endpointFieldOrOpts,
          pingField: pingFieldLegacy,
        }
      : {
          httpUrlField: endpointFieldOrOpts.httpUrlField ?? 'probe.http.url',
          icmpHostField: endpointFieldOrOpts.icmpHostField ?? 'probe.icmp.host',
          tcpAddressField:
            endpointFieldOrOpts.tcpAddressField ?? 'probe.tcp.address',
          endpointField: endpointFieldOrOpts.endpointField ?? 'endpoint',
          pingField: endpointFieldOrOpts.pingField ?? 'ping_host',
        }

  const rawExpected =
    node.customFields['probe.http.expected_status'] ??
    // @deprecated since 0.1.0, remove in 0.4.0: use probe.http.expected_status
    node.customFields['probe_expected_status']
  const expectedStatus =
    typeof rawExpected === 'number' &&
    Number.isInteger(rawExpected) &&
    rawExpected >= 100 &&
    rawExpected <= 599
      ? rawExpected
      : null

  const rawTimeout =
    node.customFields['probe.http.timeout_ms'] ??
    node.customFields['probe.icmp.timeout_ms'] ??
    node.customFields['probe.tcp.timeout_ms'] ??
    // @deprecated since 0.1.0, remove in 0.4.0: use the timeout_ms field of the probe kind
    node.customFields['probe_timeout_ms']
  const timeoutOverrideMs =
    typeof rawTimeout === 'number' &&
    Number.isFinite(rawTimeout) &&
    rawTimeout >= 250 &&
    rawTimeout <= 120_000
      ? Math.round(rawTimeout)
      : null

  // 1. Explicit dot-prefixed probe.http.url
  const rawHttp = node.customFields[opts.httpUrlField]
  if (typeof rawHttp === 'string' && rawHttp.trim()) {
    const spec = parseEndpointSpec(rawHttp)
    if (spec && spec.kind === 'http') {
      return { node, ...spec, expectedStatus, timeoutOverrideMs }
    }
  }

  // 2. Explicit dot-prefixed probe.tcp.address (supports "host:port" or "tcp://host:port")
  const rawTcp = node.customFields[opts.tcpAddressField]
  if (typeof rawTcp === 'string' && rawTcp.trim()) {
    const spec = parseTcpAddress(rawTcp)
    if (spec) {
      return { node, ...spec, expectedStatus, timeoutOverrideMs }
    }
  }

  // 3. Explicit dot-prefixed probe.icmp.host
  const rawIcmp = node.customFields[opts.icmpHostField]
  if (typeof rawIcmp === 'string' && rawIcmp.trim()) {
    const cleaned = rawIcmp.trim().replace(/^(ping|icmp):\/\//i, '')
    if (isValidHost(cleaned)) {
      return {
        node,
        kind: 'icmp',
        target: `ping://${cleaned}`,
        host: cleaned,
        port: null,
        expectedStatus,
        timeoutOverrideMs,
      }
    }
  }

  // 4. The endpoint field (http://, https://, ping://, icmp://, tcp://)
  // @deprecated since 0.1.0, remove in 0.4.0: use probe.http.url, probe.icmp.host or probe.tcp.address
  const rawEndpoint = node.customFields[opts.endpointField]
  if (typeof rawEndpoint === 'string' && rawEndpoint.trim()) {
    const spec = parseEndpointSpec(rawEndpoint)
    if (spec) {
      return { node, ...spec, expectedStatus, timeoutOverrideMs }
    }
  }

  // 5. The ping_host field
  // @deprecated since 0.1.0, remove in 0.4.0: use probe.icmp.host
  const rawPing = node.customFields[opts.pingField]
  if (typeof rawPing === 'string' && rawPing.trim()) {
    const cleaned = rawPing.trim().replace(/^(ping|icmp):\/\//i, '')
    if (isValidHost(cleaned)) {
      return {
        node,
        kind: 'icmp',
        target: `ping://${cleaned}`,
        host: cleaned,
        port: null,
        expectedStatus,
        timeoutOverrideMs,
      }
    }
  }

  return null
}

export function defaultAutoCreateTag(
  status: ProbeStatus,
): NonNullable<ReportProbeStatusPayload['autoCreateTag']> {
  switch (status) {
    case 'up':
      return {
        name: 'Probe Up',
        description: 'Managed by @blastmesh/probe when the health check succeeds.',
        color: '#16a34a',
        lineWidth: null,
        lineStyle: null,
      }
    case 'degraded':
      return {
        name: 'Probe Degraded',
        description: 'Managed by @blastmesh/probe when latency exceeds threshold.',
        color: '#d97706',
        lineWidth: 3,
        lineStyle: 'dashed',
      }
    case 'down':
      return {
        name: 'Probe Down',
        description: 'Managed by @blastmesh/probe when the endpoint or host is unreachable.',
        color: '#ef4444',
        lineWidth: 4,
        lineStyle: 'solid',
      }
  }
}

function isHealthyStatusCode(
  statusCode: number,
  expectedStatus: number | null,
): boolean {
  if (expectedStatus !== null) {
    return statusCode === expectedStatus
  }
  return statusCode >= 200 && statusCode < 300
}

export async function runSystemPing(
  host: string,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly latencyMs: number; readonly error: string | null }> {
  if (!isValidHost(host)) {
    return { ok: false, latencyMs: 0, error: `Invalid ping host "${host}"` }
  }

  const isMac = process.platform === 'darwin'
  const timeoutArg = isMac
    ? String(Math.max(100, timeoutMs))
    : String(Math.max(1, Math.ceil(timeoutMs / 1000)))
  const args = ['-n', '-c', '1', '-W', timeoutArg, host]

  const start = performance.now()
  try {
    const { stdout } = await execFileAsync('ping', args, {
      timeout: timeoutMs + 1000,
    })
    const wallMs = Math.max(0, Math.round(performance.now() - start))
    const rttMatch = stdout.match(/time[=<]\s*([0-9]+(?:\.[0-9]+)?)\s*ms/i)
    const latencyMs = rttMatch
      ? Math.max(1, Math.round(Number(rttMatch[1])))
      : Math.max(1, wallMs)
    return { ok: true, latencyMs, error: null }
  } catch (err) {
    const wallMs = Math.max(0, Math.round(performance.now() - start))
    const e = err as { stderr?: string; stdout?: string; message?: string; killed?: boolean }
    const detail =
      e.killed
        ? `ICMP ping timeout after ${timeoutMs}ms`
        : (e.stderr?.trim() || e.stdout?.split('\n').find((l) => l.includes('loss') || l.includes('Unreachable'))?.trim() || 'ICMP ping unreachable')
    return { ok: false, latencyMs: wallMs, error: detail }
  }
}

export function runTcpCheck(
  host: string,
  port: number,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly latencyMs: number; readonly error: string | null }> {
  return new Promise((resolve) => {
    const start = performance.now()
    const socket = net.createConnection({ host, port })
    let settled = false

    const finish = (ok: boolean, error: string | null) => {
      if (settled) return
      settled = true
      const latencyMs = Math.max(1, Math.round(performance.now() - start))
      socket.destroy()
      resolve({ ok, latencyMs, error })
    }

    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true, null))
    socket.once('timeout', () => finish(false, `TCP timeout after ${timeoutMs}ms`))
    socket.once('error', (err) => finish(false, err.message))
  })
}

export async function probeEndpoint(
  url: string,
  options: ProbeTargetOptions,
): Promise<ProbeOutcome> {
  const spec = parseEndpointSpec(url)
  if (!spec) {
    return {
      kind: 'http',
      status: 'down',
      httpStatus: null,
      latencyMs: 0,
      error: `Invalid target "${url}"`,
      attempts: 1,
      checkedAt: new Date().toISOString(),
    }
  }
  return probeTarget(spec, options)
}

export async function probeTarget(
  target: Pick<NodeProbeTarget, 'kind' | 'target' | 'host' | 'port'>,
  options: ProbeTargetOptions,
): Promise<ProbeOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch
  const pingImpl = options.pingImpl ?? runSystemPing
  const maxAttempts = 1 + Math.max(0, options.retries)

  let lastHttpStatus: number | null = null
  let lastLatencyMs = 0
  let lastError: string | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (target.kind === 'icmp' && target.host) {
      const res = await pingImpl(target.host, options.timeoutMs)
      lastLatencyMs = res.latencyMs
      lastHttpStatus = null
      if (res.ok) {
        return {
          kind: 'icmp',
          status: res.latencyMs > options.degradedMs ? 'degraded' : 'up',
          httpStatus: null,
          latencyMs: res.latencyMs,
          error: null,
          attempts: attempt,
          checkedAt: new Date().toISOString(),
        }
      }
      lastError = res.error ?? 'ICMP ping failed'
      continue
    }

    if (target.kind === 'tcp' && target.host && target.port) {
      const res = await runTcpCheck(target.host, target.port, options.timeoutMs)
      lastLatencyMs = res.latencyMs
      lastHttpStatus = null
      if (res.ok) {
        return {
          kind: 'tcp',
          status: res.latencyMs > options.degradedMs ? 'degraded' : 'up',
          httpStatus: null,
          latencyMs: res.latencyMs,
          error: null,
          attempts: attempt,
          checkedAt: new Date().toISOString(),
        }
      }
      lastError = res.error ?? 'TCP connect failed'
      continue
    }

    // HTTP / HTTPS fetch probe
    const start = performance.now()
    try {
      const res = await fetchImpl(target.target, {
        method: options.method,
        redirect: 'follow',
        headers: {
          'User-Agent': 'blastmesh-probe/0.1',
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(options.timeoutMs),
      })
      await res.body?.cancel().catch(() => {})

      const latencyMs = Math.max(0, Math.round(performance.now() - start))
      lastHttpStatus = res.status
      lastLatencyMs = latencyMs

      if (isHealthyStatusCode(res.status, options.expectedStatus ?? null)) {
        const status: ProbeStatus =
          latencyMs > options.degradedMs ? 'degraded' : 'up'
        return {
          kind: 'http',
          status,
          httpStatus: res.status,
          latencyMs,
          error: null,
          attempts: attempt,
          checkedAt: new Date().toISOString(),
        }
      }

      lastError = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`
    } catch (err) {
      lastLatencyMs = Math.max(0, Math.round(performance.now() - start))
      lastHttpStatus = null
      if (err instanceof Error) {
        lastError =
          err.name === 'TimeoutError' || err.name === 'AbortError'
            ? `Timeout after ${options.timeoutMs}ms`
            : err.message
      } else {
        lastError = String(err)
      }
    }
  }

  return {
    kind: target.kind,
    status: 'down',
    httpStatus: lastHttpStatus,
    latencyMs: lastLatencyMs,
    error: lastError ?? 'Probe failed',
    attempts: maxAttempts,
    checkedAt: new Date().toISOString(),
  }
}
