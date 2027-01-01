import { loadProbeConfig } from './config.js'
import {
  createHealthServer,
  runProbeCycle,
  type ProbeHealthState,
} from './runner.js'
import { PROBE_VERSION } from './version.js'

async function main() {
  const config = loadProbeConfig()

  let state: ProbeHealthState = {
    status: 'starting',
    version: PROBE_VERSION,
    blastmeshUrl: config.blastmeshUrl,
    endpointField: config.endpointField,
    pingField: config.pingField,
    intervalMs: config.intervalMs,
    lastRunAt: null,
    lastRunDurationMs: null,
    nodesTotal: 0,
    targetsTotal: 0,
    counts: { up: 0, degraded: 0, down: 0 },
    consecutiveErrors: 0,
    lastError: null,
  }

  console.log(
    `[probe] starting @blastmesh/probe ${PROBE_VERSION} -> ${config.blastmeshUrl} (endpoint="${config.endpointField}", ping="${config.pingField}", interval=${config.intervalMs}ms, timeout=${config.timeoutMs}ms, concurrency=${config.concurrency}, once=${config.once})`,
  )
  if (!config.apiToken) {
    console.warn(
      '[probe] warning: neither BLASTMESH_API_TOKEN nor DEV_AUTH_TOKEN is set; write requests may fail if BlastMesh requires auth.',
    )
  }

  let healthServer: Awaited<ReturnType<typeof createHealthServer>> | null = null
  if (!config.once && config.healthPort > 0) {
    healthServer = await createHealthServer(
      config.healthHost,
      config.healthPort,
      () => state,
    )
    console.log(
      `[probe] health server listening on http://${config.healthHost}:${healthServer.port}/healthz`,
    )
  }

  let stopping = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const executeOnce = async (): Promise<boolean> => {
    try {
      const summary = await runProbeCycle(config)
      state = {
        ...state,
        status: summary.syncErrors > 0 ? 'degraded' : 'ok',
        lastRunAt: summary.finishedAt,
        lastRunDurationMs: summary.durationMs,
        nodesTotal: summary.nodesTotal,
        targetsTotal: summary.targetsTotal,
        counts: summary.counts,
        consecutiveErrors: summary.syncErrors > 0 ? state.consecutiveErrors + 1 : 0,
        lastError:
          summary.syncErrors > 0
            ? `${summary.syncErrors} node sync error(s)`
            : null,
      }
      return summary.syncErrors === 0
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`[probe] cycle failed: ${msg}`)
      state = {
        ...state,
        status: 'degraded',
        lastRunAt: new Date().toISOString(),
        consecutiveErrors: state.consecutiveErrors + 1,
        lastError: msg,
      }
      return false
    }
  }

  if (config.once) {
    const ok = await executeOnce()
    process.exit(ok ? 0 : 1)
  }

  const scheduleNext = () => {
    if (stopping) return
    timer = setTimeout(async () => {
      if (stopping) return
      await executeOnce()
      scheduleNext()
    }, config.intervalMs)
  }

  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    console.log(`[probe] received ${signal}, shutting down...`)
    if (timer) clearTimeout(timer)
    if (healthServer) await healthServer.close()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))

  await executeOnce()
  scheduleNext()
}

main().catch((err) => {
  console.error('[probe] fatal startup error:', err)
  process.exit(1)
})
