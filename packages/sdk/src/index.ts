export type CustomFieldValue = string | number | boolean
export type CustomFieldsMap = Record<string, CustomFieldValue>
export type CustomFieldsPatch = Record<string, CustomFieldValue | null>

export interface BlastMeshNode {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly team: string
  /** Slugs of the graphs that show the node. Servers before 0.3.0 do not send it. */
  readonly graphs?: ReadonlyArray<string>
  readonly tags: ReadonlyArray<string>
  readonly computedTags: ReadonlyArray<string>
  readonly customFields: CustomFieldsMap
  readonly computedFields?: Record<string, string | number>
}

export type DependencyImpact = 'hard' | 'partial' | 'performance' | 'soft'
// @deprecated since 0.4.0, remove in 0.6.0: use impact
export type LegacyDependencyType = 'hard' | 'degraded' | 'async' | 'deployment'

export interface BlastMeshEdge {
  readonly id: string
  readonly source: string
  readonly target: string
  readonly impact: DependencyImpact
  // @deprecated since 0.4.0, remove in 0.6.0: use impact
  readonly type: LegacyDependencyType
  readonly impactDescription: string
  readonly tags: ReadonlyArray<string>
  readonly computedTags: ReadonlyArray<string>
  readonly customFields: CustomFieldsMap
}

export interface PatchMetaInput {
  /** Replace all manual tags with this list of tag slugs. */
  readonly tags?: ReadonlyArray<string>
  /** Add one or more tag slugs without removing existing tags. */
  readonly addTags?: ReadonlyArray<string>
  /** Remove one or more tag slugs without touching other tags. */
  readonly removeTags?: ReadonlyArray<string>
  /** Merge properties into customFields. Pass null to remove a key. */
  readonly customFields?: CustomFieldsPatch
}

export interface PatchEdgeInput extends PatchMetaInput {
  readonly impact?: DependencyImpact
}

export interface CheckInPayload {
  readonly status: 'ok' | 'fail'
  readonly message?: string | null
  readonly durationSeconds?: number | null
}

export interface CheckInResponse {
  readonly slug: string
  readonly statusTag: string
}

export interface CreateNodeInput {
  readonly slug: string
  readonly name: string
  readonly team: string
  readonly description?: string
  readonly tier?: number
  readonly tags?: ReadonlyArray<string>
  readonly customFields?: CustomFieldsMap
}

export interface CreateEdgeInputBase {
  /** Slug of the upstream node. */
  readonly source: string
  /** Slug of the node that depends on it. */
  readonly target: string
  readonly impactDescription?: string
  readonly tags?: ReadonlyArray<string>
  readonly customFields?: CustomFieldsMap
}

export type CreateEdgeInput =
  | (CreateEdgeInputBase & {
      readonly impact: DependencyImpact
      // @deprecated since 0.4.0, remove in 0.6.0: use impact
      readonly type?: LegacyDependencyType
    })
  | (CreateEdgeInputBase & {
      readonly impact?: undefined
      // @deprecated since 0.4.0, remove in 0.6.0: use impact
      readonly type: LegacyDependencyType
    })

export interface ReportProbeStatusPayload {
  readonly statusTag: string
  readonly managedTags: ReadonlyArray<string>
  readonly autoCreateTag?: {
    readonly name: string
    readonly description: string
    readonly color: string | null
    readonly lineWidth: number | null
    readonly lineStyle: 'solid' | 'dashed' | 'dotted' | 'double' | null
  } | null
  readonly customFields?: CustomFieldsPatch | null
}

export interface ProbeStatusResponse {
  readonly componentId: string
  readonly slug: string
  readonly statusTag: string
  readonly tagChanged: boolean
  readonly tags: ReadonlyArray<string>
  readonly customFields?: CustomFieldsMap
}

export interface ImportGraphSummary {
  readonly tags: number
  readonly customFields: number
  readonly components: number
  readonly dependencies: number
  readonly events: number
  readonly preservedSubscriptions: number
}

export interface FieldChange {
  readonly key: string
  readonly before: CustomFieldValue | null
  readonly after: CustomFieldValue | null
}

export interface NodeHistoryEntry {
  readonly id: string
  readonly componentId: string
  readonly kind: 'created' | 'tags' | 'fields' | 'probe' | 'import'
  readonly actor: string
  readonly tagsAdded: ReadonlyArray<string>
  readonly tagsRemoved: ReadonlyArray<string>
  readonly fieldChanges: ReadonlyArray<FieldChange>
  readonly createdAt: string
}

export interface BlastMeshClientOptions {
  readonly baseUrl: string
  readonly apiToken?: string | null
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
  readonly userAgent?: string
}

export class BlastMeshApiError extends Error {
  readonly status: number
  readonly path: string

  constructor(status: number, path: string, message: string) {
    super(`BlastMesh ${path} failed (${status}): ${message}`)
    this.name = 'BlastMeshApiError'
    this.status = status
    this.path = path
  }
}

export class BlastMeshClient {
  private readonly baseUrl: string
  private readonly apiToken: string | null
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly userAgent: string

  constructor(options: BlastMeshClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '')
    this.apiToken = options.apiToken?.trim() || null
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 15_000
    this.userAgent = options.userAgent ?? 'blastmesh-sdk/0.1'
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    if (this.apiToken) {
      headers['Authorization'] = `Bearer ${this.apiToken}`
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let msg = text.slice(0, 300)
      try {
        const parsed = JSON.parse(text) as { error?: string }
        if (parsed.error) msg = parsed.error
      } catch {
        // plain text error
      }
      throw new BlastMeshApiError(res.status, path, msg || res.statusText)
    }

    return (await res.json()) as T
  }

  // --- Nodes (properties & tags) ---

  async listNodes(): Promise<ReadonlyArray<BlastMeshNode>> {
    const res = await this.request<{ nodes: ReadonlyArray<BlastMeshNode> }>(
      'GET',
      '/api/v1/nodes',
    )
    return res.nodes
  }

  async getNode(slug: string): Promise<BlastMeshNode> {
    return this.request<BlastMeshNode>(
      'GET',
      `/api/v1/nodes/${encodeURIComponent(slug)}`,
    )
  }

  async updateNode(slug: string, patch: PatchMetaInput): Promise<BlastMeshNode> {
    return this.request<BlastMeshNode>(
      'PATCH',
      `/api/v1/nodes/${encodeURIComponent(slug)}`,
      patch,
    )
  }

  async setNodeFields(
    slug: string,
    customFields: CustomFieldsPatch,
  ): Promise<BlastMeshNode> {
    return this.updateNode(slug, { customFields })
  }

  async setNodeTags(
    slug: string,
    options: {
      readonly tags?: ReadonlyArray<string>
      readonly add?: ReadonlyArray<string>
      readonly remove?: ReadonlyArray<string>
    },
  ): Promise<BlastMeshNode> {
    return this.updateNode(slug, {
      tags: options.tags,
      addTags: options.add,
      removeTags: options.remove,
    })
  }

  async reportProbeStatus(
    slug: string,
    payload: ReportProbeStatusPayload,
  ): Promise<ProbeStatusResponse> {
    return this.request<ProbeStatusResponse>(
      'POST',
      `/api/v1/nodes/${encodeURIComponent(slug)}/probe-status`,
      payload,
    )
  }

  /**
   * Reports the result of a job. Works with BLASTMESH_CHECKIN_TOKEN, which is valid
   * for nothing else. The node needs the custom field `checkin.max_age_minutes`.
   */
  async checkIn(
    slug: string,
    payload: CheckInPayload,
  ): Promise<CheckInResponse> {
    return this.request<CheckInResponse>(
      'POST',
      `/api/v1/nodes/${encodeURIComponent(slug)}/checkin`,
      payload,
    )
  }

  async createNode(input: CreateNodeInput): Promise<BlastMeshNode> {
    return this.request<BlastMeshNode>('POST', '/api/v1/nodes', input)
  }

  /** Shows an existing node on a graph as well. Returns the graphs it is on then. */
  async addNodeToGraph(slug: string, graph: string): Promise<ReadonlyArray<string>> {
    const res = await this.request<{ graphs: ReadonlyArray<string> }>(
      'PUT',
      `/api/v1/nodes/${encodeURIComponent(slug)}/graphs/${encodeURIComponent(graph)}`,
    )
    return res.graphs
  }

  /** Takes the node off a graph. The node itself stays. */
  async removeNodeFromGraph(slug: string, graph: string): Promise<ReadonlyArray<string>> {
    const res = await this.request<{ graphs: ReadonlyArray<string> }>(
      'DELETE',
      `/api/v1/nodes/${encodeURIComponent(slug)}/graphs/${encodeURIComponent(graph)}`,
    )
    return res.graphs
  }

  /** Deletes the node from every graph, with its edges and history. */
  async deleteNode(slug: string): Promise<void> {
    await this.request('DELETE', `/api/v1/nodes/${encodeURIComponent(slug)}`)
  }

  async getNodeHistory(
    slug: string,
    options?: { readonly limit?: number },
  ): Promise<ReadonlyArray<NodeHistoryEntry>> {
    const qs =
      options?.limit !== undefined
        ? `?limit=${encodeURIComponent(String(options.limit))}`
        : ''
    const res = await this.request<{
      readonly slug: string
      readonly history: ReadonlyArray<NodeHistoryEntry>
    }>('GET', `/api/v1/nodes/${encodeURIComponent(slug)}/history${qs}`)
    return res.history
  }

  // --- Edges (properties & tags) ---

  async listEdges(): Promise<ReadonlyArray<BlastMeshEdge>> {
    const res = await this.request<{ edges: ReadonlyArray<BlastMeshEdge> }>(
      'GET',
      '/api/v1/edges',
    )
    return res.edges
  }

  async createEdge(input: CreateEdgeInput): Promise<BlastMeshEdge> {
    return this.request<BlastMeshEdge>('POST', '/api/v1/edges', input)
  }

  async updateEdge(id: string, patch: PatchEdgeInput): Promise<BlastMeshEdge> {
    return this.request<BlastMeshEdge>(
      'PATCH',
      `/api/v1/edges/${encodeURIComponent(id)}`,
      patch,
    )
  }

  async setEdgeFields(
    id: string,
    customFields: CustomFieldsPatch,
  ): Promise<BlastMeshEdge> {
    return this.updateEdge(id, { customFields })
  }

  async setEdgeTags(
    id: string,
    options: {
      readonly tags?: ReadonlyArray<string>
      readonly add?: ReadonlyArray<string>
      readonly remove?: ReadonlyArray<string>
    },
  ): Promise<BlastMeshEdge> {
    return this.updateEdge(id, {
      tags: options.tags,
      addTags: options.add,
      removeTags: options.remove,
    })
  }

  // --- Whole-graph JSON export / import ---

  async exportGraph<T = Record<string, unknown>>(options?: {
    readonly includeEvents?: boolean
  }): Promise<T> {
    const qs =
      options?.includeEvents === false ? '?includeEvents=false' : ''
    return this.request<T>('GET', `/api/graph/export${qs}`)
  }

  async importGraph(graph: unknown): Promise<ImportGraphSummary> {
    return this.request<ImportGraphSummary>(
      'POST',
      '/api/v1/graph/import',
      graph,
    )
  }
}

export function createBlastMeshClient(
  options: BlastMeshClientOptions,
): BlastMeshClient {
  return new BlastMeshClient(options)
}
