export type ProbeMethod = 'GET' | 'HEAD'

export interface ProbeConfig {
  readonly blastmeshUrl: string
  readonly apiToken: string | null
  readonly httpUrlField: string
  readonly icmpHostField: string
  readonly tcpAddressField: string
  readonly endpointField: string
  readonly pingField: string
  readonly resultPrefix: string
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly degradedMs: number
  readonly retries: number
  readonly concurrency: number
  readonly method: ProbeMethod
  readonly tagUp: string
  readonly tagDegraded: string
  readonly tagDown: string
  readonly updateMetrics: boolean
  readonly healthHost: string
  readonly healthPort: number
  readonly once: boolean
}

function parseIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw?.trim()) return fallback
  const n = Number(raw.trim())
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.round(n)))
}

function parseSlugEnv(raw: string | undefined, fallback: string): string {
  const val = raw?.trim().toLowerCase()
  if (!val || !/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(val)) return fallback
  return val
}

export function loadProbeConfig(
  env: Record<string, string | undefined> = process.env,
): ProbeConfig {
  const rawUrl = env['BLASTMESH_URL']?.trim() || 'http://127.0.0.1:3000'
  const blastmeshUrl = rawUrl.replace(/\/+$/, '')

  const apiToken =
    env['BLASTMESH_API_TOKEN']?.trim() ||
    env['DEV_AUTH_TOKEN']?.trim() ||
    null

  const rawMethod = env['PROBE_METHOD']?.trim().toUpperCase()
  const method: ProbeMethod = rawMethod === 'HEAD' ? 'HEAD' : 'GET'

  return {
    blastmeshUrl,
    apiToken,
    httpUrlField: env['PROBE_HTTP_URL_FIELD']?.trim() || 'probe.http.url',
    icmpHostField: env['PROBE_ICMP_HOST_FIELD']?.trim() || 'probe.icmp.host',
    tcpAddressField:
      env['PROBE_TCP_ADDRESS_FIELD']?.trim() || 'probe.tcp.address',
    endpointField: env['PROBE_ENDPOINT_FIELD']?.trim() || 'endpoint',
    pingField: env['PROBE_PING_FIELD']?.trim() || 'ping_host',
    resultPrefix: env['PROBE_RESULT_PREFIX']?.trim() || 'probe.result',
    intervalMs: parseIntEnv(env['PROBE_INTERVAL_MS'], 30_000, 1_000, 3_600_000),
    timeoutMs: parseIntEnv(env['PROBE_TIMEOUT_MS'], 5_000, 250, 120_000),
    degradedMs: parseIntEnv(env['PROBE_DEGRADED_MS'], 1_500, 1, 120_000),
    retries: parseIntEnv(env['PROBE_RETRIES'], 1, 0, 5),
    concurrency: parseIntEnv(env['PROBE_CONCURRENCY'], 8, 1, 64),
    method,
    tagUp: parseSlugEnv(env['PROBE_TAG_UP'], 'probe.status.up'),
    tagDegraded: parseSlugEnv(env['PROBE_TAG_DEGRADED'], 'probe.status.degraded'),
    tagDown: parseSlugEnv(env['PROBE_TAG_DOWN'], 'probe.status.down'),
    updateMetrics: env['PROBE_UPDATE_METRICS'] !== 'false',
    healthHost: env['PROBE_HEALTH_HOST']?.trim() || '0.0.0.0',
    healthPort: parseIntEnv(env['PROBE_HEALTH_PORT'], 3001, 0, 65_535),
    once: env['PROBE_ONCE'] === 'true',
  }
}
