import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadProbeConfig } from './config.js'
import { extractNodeProbeTarget, probeEndpoint } from './prober.js'
import { createHealthServer, runProbeCycle } from './runner.js'

interface RecordedUpdate {
  readonly slug: string
  readonly authHeader: string | undefined
  readonly body: Record<string, unknown>
}

describe('@blastmesh/probe', () => {
  let targetServer: http.Server
  let targetBaseUrl: string
  let flakyHits = 0

  beforeAll(async () => {
    targetServer = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'text/plain' })
        res.end('ok')
        return
      }
      if (req.url === '/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/plain' })
          res.end('slow-ok')
        }, 80)
        return
      }
      if (req.url === '/fail') {
        res.writeHead(503, { 'Content-Type': 'text/plain' })
        res.end('unavailable')
        return
      }
      if (req.url === '/flaky') {
        flakyHits += 1
        if (flakyHits === 1) {
          res.writeHead(502)
          res.end('bad gateway')
          return
        }
        res.writeHead(200)
        res.end('recovered')
        return
      }
      res.writeHead(404)
      res.end('not found')
    })

    await new Promise<void>((resolve) => {
      targetServer.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = targetServer.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind target server')
    }
    targetBaseUrl = `http://127.0.0.1:${addr.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => targetServer.close(() => resolve()))
  })

  it('loads sensible defaults and parses env overrides', () => {
    const def = loadProbeConfig({})
    expect(def.blastmeshUrl).toBe('http://127.0.0.1:3000')
    expect(def.httpUrlField).toBe('probe.http.url')
    expect(def.tagUp).toBe('probe.status.up')
    expect(def.tagDegraded).toBe('probe.status.degraded')
    expect(def.tagDown).toBe('probe.status.down')

    const custom = loadProbeConfig({
      BLASTMESH_URL: 'https://mesh.example.com/',
      BLASTMESH_API_TOKEN: 'secret-tok',
      PROBE_HTTP_URL_FIELD: 'health_url',
      PROBE_INTERVAL_MS: '15000',
      PROBE_METHOD: 'head',
      PROBE_ONCE: 'true',
    })
    expect(custom.blastmeshUrl).toBe('https://mesh.example.com')
    expect(custom.apiToken).toBe('secret-tok')
    expect(custom.httpUrlField).toBe('health_url')
    expect(custom.intervalMs).toBe(15000)
    expect(custom.method).toBe('HEAD')
    expect(custom.once).toBe(true)
  })

  it('extracts valid http/https probe targets and ignores missing or non-http values', () => {
    const baseNode = {
      id: 'cmp-1',
      slug: 'api',
      name: 'API',
      team: 'Core',
      tags: [],
      computedTags: [],
    }
    expect(extractNodeProbeTarget({ ...baseNode, customFields: {} })).toBeNull()
    expect(
      extractNodeProbeTarget({
        ...baseNode,
        customFields: { 'probe.http.url': 'ftp://example.com' },
      }),
    ).toBeNull()

    expect(
      extractNodeProbeTarget({
        ...baseNode,
        customFields: {
          'probe.http.url': 'https://service.example.com',
          'checkin.max_age_minutes': 60,
        },
      }),
    ).toBeNull()

    const dotHttp = extractNodeProbeTarget({
      ...baseNode,
      customFields: {
        'probe.http.url': 'https://api.example.com/healthz',
        'probe.http.expected_status': 204,
        'probe.http.timeout_ms': 2500,
        'probe.icmp.host': '10.0.0.5',
      },
    })
    expect(dotHttp?.kind).toBe('http')
    expect(dotHttp?.target).toBe('https://api.example.com/healthz')
    expect(dotHttp?.expectedStatus).toBe(204)
    expect(dotHttp?.timeoutOverrideMs).toBe(2500)

    const dotIcmp = extractNodeProbeTarget({
      ...baseNode,
      customFields: { 'probe.icmp.host': '10.0.0.5' },
    })
    expect(dotIcmp?.kind).toBe('icmp')
    expect(dotIcmp?.host).toBe('10.0.0.5')

    const dotTcp = extractNodeProbeTarget({
      ...baseNode,
      customFields: { 'probe.tcp.address': '10.0.0.5:1883' },
    })
    expect(dotTcp?.kind).toBe('tcp')
    expect(dotTcp?.host).toBe('10.0.0.5')
    expect(dotTcp?.port).toBe(1883)
  })

  it('supports real ICMP ping and TCP connect checks', async () => {
    const pingRes = await probeEndpoint('ping://127.0.0.1', {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 500,
      retries: 0,
    })
    expect(pingRes.kind).toBe('icmp')
    expect(pingRes.status).toBe('up')
    expect(pingRes.latencyMs).toBeGreaterThanOrEqual(1)

    const addr = targetServer.address()
    if (!addr || typeof addr === 'string') throw new Error('no target port')
    const tcpRes = await probeEndpoint(`tcp://127.0.0.1:${addr.port}`, {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 500,
      retries: 0,
    })
    expect(tcpRes.kind).toBe('tcp')
    expect(tcpRes.status).toBe('up')
  })

  it('classifies up, degraded, down, and retries flaky endpoints', async () => {
    const up = await probeEndpoint(`${targetBaseUrl}/ok`, {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 500,
      retries: 0,
    })
    expect(up.status).toBe('up')
    expect(up.httpStatus).toBe(200)
    expect(up.error).toBeNull()

    const degraded = await probeEndpoint(`${targetBaseUrl}/slow`, {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 30,
      retries: 0,
    })
    expect(degraded.status).toBe('degraded')
    expect(degraded.httpStatus).toBe(200)

    const down = await probeEndpoint(`${targetBaseUrl}/fail`, {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 500,
      retries: 1,
    })
    expect(down.status).toBe('down')
    expect(down.httpStatus).toBe(503)
    expect(down.attempts).toBe(2)
    expect(down.error).toContain('503')

    flakyHits = 0
    const recovered = await probeEndpoint(`${targetBaseUrl}/flaky`, {
      method: 'GET',
      timeoutMs: 2000,
      degradedMs: 500,
      retries: 1,
    })
    expect(recovered.status).toBe('up')
    expect(recovered.attempts).toBe(2)
  })

  it('runs a full sync cycle against BlastMesh API and reports status tags with auth', async () => {
    const updates: Array<RecordedUpdate> = []

    const mockBlastMesh = http.createServer((req, res) => {
      if (req.url === '/api/v1/nodes' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            nodes: [
              {
                id: 'cmp-ok',
                slug: 'svc-ok',
                name: 'Healthy Service',
                team: 'Core',
                tags: ['core'],
                computedTags: [],
                customFields: { 'probe.http.url': `${targetBaseUrl}/ok` },
              },
              {
                id: 'cmp-down',
                slug: 'svc-down',
                name: 'Down Service',
                team: 'Core',
                tags: [],
                computedTags: [],
                customFields: { 'probe.http.url': `${targetBaseUrl}/fail` },
              },
              {
                id: 'cmp-no-ep',
                slug: 'svc-manual',
                name: 'No Endpoint',
                team: 'Core',
                tags: [],
                computedTags: [],
                customFields: {},
              },
            ],
          }),
        )
        return
      }

      const match = req.url?.match(/^\/api\/v1\/nodes\/([^/]+)\/probe-status$/)
      if (match && req.method === 'POST') {
        const chunks: Array<Buffer> = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          const body = JSON.parse(
            Buffer.concat(chunks).toString('utf8'),
          ) as Record<string, unknown>
          const slug = decodeURIComponent(match[1]!)
          updates.push({
            slug,
            authHeader: req.headers.authorization,
            body,
          })
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              componentId: `cmp-${slug}`,
              slug,
              statusTag: body.statusTag,
              tagChanged: true,
              tags: [body.statusTag],
            }),
          )
        })
        return
      }

      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => {
      mockBlastMesh.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = mockBlastMesh.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind mock BlastMesh server')
    }

    try {
      const config = loadProbeConfig({
        BLASTMESH_URL: `http://127.0.0.1:${addr.port}`,
        BLASTMESH_API_TOKEN: 'probe-secret',
        PROBE_RETRIES: '0',
        PROBE_DEGRADED_MS: '500',
      })

      const silentLogger = {
        info: () => {},
        warn: () => {},
        error: () => {},
      }
      const summary = await runProbeCycle(config, { logger: silentLogger })

      expect(summary.nodesTotal).toBe(3)
      expect(summary.targetsTotal).toBe(2)
      expect(summary.counts).toEqual({ up: 1, degraded: 0, down: 1 })
      expect(summary.updatedTags).toBe(2)
      expect(summary.syncErrors).toBe(0)

      expect(updates).toHaveLength(2)
      const okUpdate = updates.find((u) => u.slug === 'svc-ok')
      const downUpdate = updates.find((u) => u.slug === 'svc-down')

      expect(okUpdate?.authHeader).toBe('Bearer probe-secret')
      expect(okUpdate?.body.statusTag).toBe('probe.status.up')
      expect(downUpdate?.authHeader).toBe('Bearer probe-secret')
      expect(downUpdate?.body.statusTag).toBe('probe.status.down')
    } finally {
      await new Promise<void>((resolve) => mockBlastMesh.close(() => resolve()))
    }
  })

  it('serves /healthz with 200 when healthy and 503 after repeated sync errors', async () => {
    let consecutiveErrors = 0
    const health = await createHealthServer('127.0.0.1', 0, () => ({
      status: consecutiveErrors >= 3 ? 'degraded' : 'ok',
      version: '0.0.0',
      blastmeshUrl: 'http://127.0.0.1:3000',
      intervalMs: 30_000,
      lastRunAt: new Date().toISOString(),
      lastRunDurationMs: 20,
      nodesTotal: 2,
      targetsTotal: 2,
      counts: { up: 2, degraded: 0, down: 0 },
      consecutiveErrors,
      lastError: null,
    }))

    try {
      const okRes = await fetch(`http://127.0.0.1:${health.port}/healthz`)
      expect(okRes.status).toBe(200)
      const okBody = (await okRes.json()) as { status: string }
      expect(okBody.status).toBe('ok')

      consecutiveErrors = 3
      const badRes = await fetch(`http://127.0.0.1:${health.port}/healthz`)
      expect(badRes.status).toBe(503)
    } finally {
      await health.close()
    }
  })
})
