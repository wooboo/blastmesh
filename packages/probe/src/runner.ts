import http from 'node:http'
import { BlastMeshClient, type BlastMeshNode } from '@blastmesh/sdk'
import type { ProbeConfig } from './config.js'
import {
  defaultAutoCreateTag,
  extractNodeProbeTarget,
  probeTarget,
  type ProbeKind,
  type ProbeOutcome,
  type ProbeStatus,
} from './prober.js'
import { PROBE_VERSION } from './version.js'

export interface NodeCycleResult {
  readonly slug: string
  readonly kind: ProbeKind
  readonly target: string
  readonly outcome: ProbeOutcome
  readonly statusTag: string
  readonly tagChanged: boolean
  readonly syncError: string | null
}

export interface CycleSummary {
  readonly startedAt: string
  readonly finishedAt: string
  readonly durationMs: number
  readonly nodesTotal: number
  readonly targetsTotal: number
  readonly counts: Record<ProbeStatus, number>
  readonly updatedTags: number
  readonly syncErrors: number
  readonly results: ReadonlyArray<NodeCycleResult>
}

export interface ProbeHealthState {
  readonly status: 'starting' | 'ok' | 'degraded'
  readonly version: string
  readonly blastmeshUrl: string
  readonly endpointField: string
  readonly pingField: string
  readonly intervalMs: number
  readonly lastRunAt: string | null
  readonly lastRunDurationMs: number | null
  readonly nodesTotal: number
  readonly targetsTotal: number
  readonly counts: Record<ProbeStatus, number>
  readonly consecutiveErrors: number
  readonly lastError: string | null
}

export interface ProbeLogger {
  readonly info: (message: string) => void
  readonly warn: (message: string) => void
  readonly error: (message: string) => void
}

const defaultLogger: ProbeLogger = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(msg),
  error: (msg) => console.error(msg),
}

async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<R>> {
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const runWorker = async () => {
    while (true) {
      const idx = nextIndex++
      if (idx >= items.length) return
      results[idx] = await worker(items[idx]!)
    }
  }

  const workerCount = Math.min(Math.max(1, limit), items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}

function statusTagFor(config: ProbeConfig, status: ProbeStatus): string {
  switch (status) {
    case 'up':
      return config.tagUp
    case 'degraded':
      return config.tagDegraded
    case 'down':
      return config.tagDown
  }
}

// Fields already reported, so that a long-running probe logs each of them once.
const reportedDeprecations = new Set<string>()

function warnAboutDeprecatedFields(
  nodes: ReadonlyArray<BlastMeshNode>,
  config: ProbeConfig,
  logger: ProbeLogger,
) {
  const current = [config.httpUrlField, config.icmpHostField, config.tcpAddressField]
  const replacements: Record<string, string> = {
    [config.endpointField]: `"${config.httpUrlField}", "${config.icmpHostField}" or "${config.tcpAddressField}"`,
    [config.pingField]: `"${config.icmpHostField}"`,
    probe_expected_status: '"probe.http.expected_status"',
    probe_timeout_ms: '"probe.http.timeout_ms", "probe.icmp.timeout_ms" or "probe.tcp.timeout_ms"',
  }
  for (const [field, replacement] of Object.entries(replacements)) {
    if (reportedDeprecations.has(field) || current.includes(field)) continue
    const users = nodes.filter((n) => (n.customFields[field] ?? null) !== null).map((n) => n.slug)
    if (users.length === 0) continue
    reportedDeprecations.add(field)
    const more = users.length > 5 ? ` and ${users.length - 5} more` : ''
    logger.warn(
      `[probe] deprecated: the field "${field}" stops working in 0.4.0, use ${replacement} instead (${users.slice(0, 5).join(', ')}${more})`,
    )
  }
}

export async function runProbeCycle(
  config: ProbeConfig,
  deps?: {
    readonly client?: BlastMeshClient
    readonly fetchImpl?: typeof fetch
    readonly pingImpl?: (
      host: string,
      timeoutMs: number,
    ) => Promise<{ readonly ok: boolean; readonly latencyMs: number; readonly error: string | null }>
    readonly logger?: ProbeLogger
  },
): Promise<CycleSummary> {
  const startedAt = new Date().toISOString()
  const startedMs = performance.now()
  const logger = deps?.logger ?? defaultLogger
  const client =
    deps?.client ??
    new BlastMeshClient({
      baseUrl: config.blastmeshUrl,
      apiToken: config.apiToken,
      fetchImpl: deps?.fetchImpl,
      userAgent: `blastmesh-probe/${PROBE_VERSION}`,
    })

  const nodes = await client.listNodes()
  warnAboutDeprecatedFields(nodes, config, logger)
  const targets = nodes
    .map((node) =>
      extractNodeProbeTarget(node, {
        httpUrlField: config.httpUrlField,
        icmpHostField: config.icmpHostField,
        tcpAddressField: config.tcpAddressField,
        endpointField: config.endpointField,
        pingField: config.pingField,
      }),
    )
    .filter((t): t is NonNullable<typeof t> => t !== null)

  const managedTags = Array.from(
    new Set([config.tagUp, config.tagDegraded, config.tagDown]),
  )

  const results = await mapWithConcurrency(
    targets,
    config.concurrency,
    async (target): Promise<NodeCycleResult> => {
      const outcome = await probeTarget(target, {
        method: config.method,
        timeoutMs: target.timeoutOverrideMs ?? config.timeoutMs,
        degradedMs: config.degradedMs,
        retries: config.retries,
        expectedStatus: target.expectedStatus,
        fetchImpl: deps?.fetchImpl,
        pingImpl: deps?.pingImpl,
      })

      const statusTag = statusTagFor(config, outcome.status)
      const p = config.resultPrefix
      const metricsPatch: Record<string, string | number | boolean | null> | null =
        config.updateMetrics
          ? {
              [`${p}.kind`]: outcome.kind,
              [`${p}.latency_ms`]: outcome.latencyMs,
              [`${p}.http_status`]: outcome.httpStatus,
              [`${p}.checked_at`]: outcome.checkedAt,
              [`${p}.error`]: outcome.error,
            }
          : null

      try {
        const res = await client.reportProbeStatus(target.node.slug, {
          statusTag,
          managedTags,
          autoCreateTag: defaultAutoCreateTag(outcome.status),
          customFields: metricsPatch,
        })

        const statusLabel = outcome.status.toUpperCase().padEnd(8)
        const protoLabel =
          outcome.kind === 'http'
            ? outcome.httpStatus !== null
              ? `HTTP ${outcome.httpStatus}`
              : 'HTTP ERR'
            : outcome.kind.toUpperCase()
        const changeNote = res.tagChanged ? ` -> tag:${statusTag} (updated)` : ''
        const errNote = outcome.error ? ` (${outcome.error})` : ''

        logger.info(
          `[probe] ${statusLabel} ${target.node.slug} ${target.target} ${protoLabel} ${outcome.latencyMs}ms${changeNote}${errNote}`,
        )

        return {
          slug: target.node.slug,
          kind: target.kind,
          target: target.target,
          outcome,
          statusTag,
          tagChanged: res.tagChanged,
          syncError: null,
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        logger.error(
          `[probe] SYNC_ERR ${target.node.slug} (${statusTag}): ${msg}`,
        )
        return {
          slug: target.node.slug,
          kind: target.kind,
          target: target.target,
          outcome,
          statusTag,
          tagChanged: false,
          syncError: msg,
        }
      }
    },
  )

  const counts: Record<ProbeStatus, number> = { up: 0, degraded: 0, down: 0 }
  let updatedTags = 0
  let syncErrors = 0

  for (const r of results) {
    counts[r.outcome.status] += 1
    if (r.tagChanged) updatedTags += 1
    if (r.syncError) syncErrors += 1
  }

  const finishedAt = new Date().toISOString()
  const durationMs = Math.max(0, Math.round(performance.now() - startedMs))

  logger.info(
    `[probe] cycle complete in ${durationMs}ms: ${targets.length}/${nodes.length} nodes probed (up=${counts.up}, degraded=${counts.degraded}, down=${counts.down}, tagUpdates=${updatedTags}, syncErrors=${syncErrors})`,
  )

  return {
    startedAt,
    finishedAt,
    durationMs,
    nodesTotal: nodes.length,
    targetsTotal: targets.length,
    counts,
    updatedTags,
    syncErrors,
    results,
  }
}

export function createHealthServer(
  host: string,
  port: number,
  getState: () => ProbeHealthState,
): Promise<{
  readonly server: http.Server
  readonly port: number
  readonly close: () => Promise<void>
}> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/healthz' && req.method === 'GET') {
        const state = getState()
        const ok = state.consecutiveErrors < 3
        res.writeHead(ok ? 200 : 503, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(`${JSON.stringify(state)}\n`)
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{"error":"Not found"}\n')
    })

    server.on('error', reject)
    server.listen(port, host, () => {
      const addr = server.address()
      const boundPort = typeof addr === 'object' && addr ? addr.port : port
      resolve({
        server,
        port: boundPort,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose())
          }),
      })
    })
  })
}
