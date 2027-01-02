import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { createBlastMeshClient } from './index.js'

describe('@blastmesh/sdk', () => {
  it('reads and writes node/edge properties and tags with Bearer auth', async () => {
    const seen: Array<{ method: string; url: string; auth?: string; body?: unknown }> = []

    const server = http.createServer((req, res) => {
      const chunks: Array<Buffer> = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        const body = raw ? (JSON.parse(raw) as unknown) : undefined
        seen.push({
          method: req.method ?? 'GET',
          url: req.url ?? '/',
          auth: req.headers.authorization,
          body,
        })

        if (req.url === '/api/v1/nodes' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              nodes: [
                {
                  id: 'cmp-1',
                  slug: 'app-host-1',
                  name: 'App Host 1',
                  team: 'Hosts',
                  tags: ['host'],
                  computedTags: [],
                  customFields: { 'probe.icmp.host': '192.0.2.10' },
                },
              ],
            }),
          )
          return
        }

        if (req.url === '/api/v1/nodes/app-host-1' && req.method === 'PATCH') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              id: 'cmp-1',
              slug: 'app-host-1',
              name: 'App Host 1',
              team: 'Hosts',
              tags: ['host', 'probe-up'],
              computedTags: [],
              customFields: { 'probe.icmp.host': '192.0.2.10', 'probe.result.latency_ms': 1 },
            }),
          )
          return
        }

        if (req.url === '/api/v1/edges' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              edges: [
                {
                  id: 'dep-1',
                  source: 'app-host-1',
                  target: 'edge-proxy',
                  impact: 'hard',
                  type: 'hard',
                  impactDescription: 'Host down',
                  tags: ['network'],
                  computedTags: [],
                  customFields: {},
                },
              ],
            }),
          )
          return
        }

        if (req.url === '/api/v1/edges/dep-1' && req.method === 'PATCH') {
          const patchBody = body as { impact?: string } | undefined
          const impact = patchBody?.impact ?? 'hard'
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              id: 'dep-1',
              source: 'app-host-1',
              target: 'edge-proxy',
              impact,
              type: impact === 'partial' ? 'degraded' : 'hard',
              impactDescription: 'Host down',
              tags: ['network'],
              computedTags: [],
              customFields: { bandwidth_gbps: 10 },
            }),
          )
          return
        }

        res.writeHead(404)
        res.end('{"error":"not found"}')
      })
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Bind failed')

    try {
      const client = createBlastMeshClient({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        apiToken: 'sdk-token',
      })

      const nodes = await client.listNodes()
      expect(nodes).toHaveLength(1)
      expect(nodes[0]?.slug).toBe('app-host-1')

      const updatedNode = await client.updateNode('app-host-1', {
        addTags: ['probe-up'],
        customFields: { 'probe.result.latency_ms': 1 },
      })
      expect(updatedNode.tags).toEqual(['host', 'probe-up'])
      expect(updatedNode.customFields['probe.result.latency_ms']).toBe(1)

      const edges = await client.listEdges()
      expect(edges).toHaveLength(1)
      expect(edges[0]?.impact).toBe('hard')

      const updatedEdge = await client.setEdgeFields('dep-1', {
        bandwidth_gbps: 10,
      })
      expect(updatedEdge.customFields.bandwidth_gbps).toBe(10)

      const patchedImpact = await client.updateEdge('dep-1', {
        impact: 'partial',
      })
      expect(patchedImpact.impact).toBe('partial')
      expect(patchedImpact.type).toBe('degraded')

      expect(seen.every((s) => s.auth === 'Bearer sdk-token')).toBe(true)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('checks in and manages nodes and edges', async () => {
    const seen: Array<{ url: string; method?: string; body: unknown }> = []
    const client = createBlastMeshClient({
      baseUrl: 'https://mesh.example.com/',
      apiToken: 'checkin-token',
      fetchImpl: async (input, init) => {
        seen.push({
          url: String(input),
          method: init?.method,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        })
        return Response.json({ slug: 'nightly', statusTag: 'probe.status.up' })
      },
    })
    const node = { slug: 'nightly', name: 'Nightly', team: 'Jobs' }
    const edge = { source: 'nas', target: 'nightly', impact: 'hard' } as const
    const legacyEdge = { source: 'nas', target: 'nightly', type: 'degraded' } as const
    await client.createNode(node)
    await client.createEdge(edge)
    await client.createEdge(legacyEdge)
    const res = await client.checkIn('nightly', { status: 'ok', durationSeconds: 12 })
    await client.deleteNode('nightly')

    expect(res.statusTag).toBe('probe.status.up')
    const base = 'https://mesh.example.com/api/v1'
    expect(seen).toEqual([
      { url: `${base}/nodes`, method: 'POST', body: node },
      { url: `${base}/edges`, method: 'POST', body: edge },
      { url: `${base}/edges`, method: 'POST', body: legacyEdge },
      {
        url: `${base}/nodes/nightly/checkin`,
        method: 'POST',
        body: { status: 'ok', durationSeconds: 12 },
      },
      { url: `${base}/nodes/nightly`, method: 'DELETE', body: null },
    ])
  })
})
