import crypto from 'node:crypto'
import type { LiveUpdates } from '@/db/client'

export type MeshRealtimeEventType =
  | 'connected'
  | 'mesh.updated'
  | 'probe.updated'
  | 'schedule.transition'
  | 'event.updated'

export interface MeshRealtimeEvent {
  readonly id: number
  readonly type: MeshRealtimeEventType
  readonly reason: string
  readonly componentSlugs?: ReadonlyArray<string>
  readonly tagSlug?: string
  readonly scheduleId?: string
  readonly timestamp: string
}

type RealtimeListener = (event: MeshRealtimeEvent) => void

interface RealtimeBusState {
  origin: string
  nextId: number
  listeners: Set<RealtimeListener>
  streamClosers: Set<() => void>
  ticker: ReturnType<typeof setInterval> | null
  lastScheduleFingerprint: string | null
  liveUpdates: LiveUpdates | null
}

/** PostgreSQL NOTIFY payloads must stay strictly under 8000 bytes. */
const MAX_NOTIFY_BYTES = 7_999
const GLOBAL_BUS_KEY = '__blastmesh_realtime_bus__'

function getBusState(): RealtimeBusState {
  const g = globalThis as Record<string, unknown>
  if (!g[GLOBAL_BUS_KEY]) {
    g[GLOBAL_BUS_KEY] = {
      origin: crypto.randomUUID(),
      nextId: 1,
      listeners: new Set<RealtimeListener>(),
      streamClosers: new Set<() => void>(),
      ticker: null,
      lastScheduleFingerprint: null,
      liveUpdates: null,
    } satisfies RealtimeBusState
  }
  return g[GLOBAL_BUS_KEY] as RealtimeBusState
}

function publishLocalEvent(input: {
  readonly type: Exclude<MeshRealtimeEventType, 'connected'>
  readonly reason: string
  readonly componentSlugs?: ReadonlyArray<string>
  readonly tagSlug?: string
  readonly scheduleId?: string
  readonly timestamp?: string
}): MeshRealtimeEvent {
  const state = getBusState()
  const event: MeshRealtimeEvent = {
    id: state.nextId++,
    type: input.type,
    reason: input.reason,
    ...(input.componentSlugs && input.componentSlugs.length > 0
      ? { componentSlugs: input.componentSlugs }
      : {}),
    ...(input.tagSlug ? { tagSlug: input.tagSlug } : {}),
    ...(input.scheduleId ? { scheduleId: input.scheduleId } : {}),
    timestamp: input.timestamp ?? new Date().toISOString(),
  }

  for (const listener of state.listeners) {
    try {
      listener(event)
    } catch {
      // Isolate individual listener/stream failures
    }
  }
  return event
}

function encodeWireEvent(origin: string, event: MeshRealtimeEvent): string {
  const base = {
    origin,
    type: event.type,
    reason: event.reason,
    ...(event.tagSlug ? { tagSlug: event.tagSlug } : {}),
    ...(event.scheduleId ? { scheduleId: event.scheduleId } : {}),
    timestamp: event.timestamp,
  }
  if (event.componentSlugs && event.componentSlugs.length > 0) {
    const full = JSON.stringify({ ...base, componentSlugs: event.componentSlugs })
    if (Buffer.byteLength(full, 'utf8') <= MAX_NOTIFY_BYTES) return full
  }
  const slim = JSON.stringify(base)
  if (Buffer.byteLength(slim, 'utf8') <= MAX_NOTIFY_BYTES) return slim
  return JSON.stringify({
    origin,
    type: 'mesh.updated',
    reason: 'mesh:updated',
    timestamp: event.timestamp,
  })
}

const REMOTE_EVENT_TYPES = new Set<string>(['mesh.updated', 'probe.updated', 'event.updated'])

function handleIncomingPayload(state: RealtimeBusState, raw: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return
  }
  if (!parsed || typeof parsed !== 'object') return
  const data = parsed as Record<string, unknown>
  if (typeof data.origin !== 'string' || data.origin === state.origin) return
  if (typeof data.type !== 'string' || !REMOTE_EVENT_TYPES.has(data.type)) return
  if (typeof data.reason !== 'string') return

  const componentSlugs =
    Array.isArray(data.componentSlugs) &&
    data.componentSlugs.every((s): s is string => typeof s === 'string')
      ? data.componentSlugs
      : undefined
  const tagSlug = typeof data.tagSlug === 'string' ? data.tagSlug : undefined
  const scheduleId = typeof data.scheduleId === 'string' ? data.scheduleId : undefined
  const timestamp = typeof data.timestamp === 'string' ? data.timestamp : undefined

  publishLocalEvent({
    type: data.type as 'mesh.updated' | 'probe.updated' | 'event.updated',
    reason: data.reason,
    componentSlugs,
    tagSlug,
    scheduleId,
    timestamp,
  })
}

/**
 * Connects this process's event bus to a cross-replica channel (`Store.liveUpdates`).
 * Idempotent per channel instance.
 */
export function attachLiveUpdates(liveUpdates: LiveUpdates): void {
  const state = getBusState()
  if (state.liveUpdates === liveUpdates) return
  state.liveUpdates = liveUpdates
  liveUpdates.listen(
    (payload) => handleIncomingPayload(state, payload),
    () => {
      publishLocalEvent({
        type: 'mesh.updated',
        reason: 'live-updates:reconnected',
      })
    },
  )
}

/** Disconnects the current cross-replica channel (primarily for cleanup/tests). */
export function detachLiveUpdates(): void {
  getBusState().liveUpdates = null
}

/**
 * Publishes a domain change event to all live SSE clients and any server-side
 * subscribers (e.g. future Web Push / webhook dispatchers).
 */
export function publishMeshEvent(input: {
  readonly type: Exclude<MeshRealtimeEventType, 'connected'>
  readonly reason: string
  readonly componentSlugs?: ReadonlyArray<string>
  readonly tagSlug?: string
  readonly scheduleId?: string
}): MeshRealtimeEvent {
  const event = publishLocalEvent(input)
  const state = getBusState()
  if (state.liveUpdates && input.type !== 'schedule.transition') {
    const payload = encodeWireEvent(state.origin, event)
    void state.liveUpdates.send(payload).catch((err) => {
      console.error(
        '[realtime] failed to notify other replicas:',
        err instanceof Error ? err.message : String(err),
      )
    })
  }
  return event
}

/**
 * Subscribe to live mesh events. Returns an unsubscribe callback.
 * Future push notification dispatchers can register here without touching
 * service mutation logic.
 */
export function subscribeMeshEvents(listener: RealtimeListener): () => void {
  const state = getBusState()
  state.listeners.add(listener)
  return () => {
    state.listeners.delete(listener)
  }
}

export function registerRealtimeStream(close: () => void): () => void {
  const state = getBusState()
  state.streamClosers.add(close)
  return () => {
    state.streamClosers.delete(close)
  }
}

export function closeRealtimeStreams(): void {
  const state = getBusState()
  for (const close of Array.from(state.streamClosers)) {
    try {
      close()
    } catch {
      // Ignore already-closed stream errors during shutdown
    }
  }
  state.streamClosers.clear()
}

export function getRealtimeSubscriberCount(): number {
  return getBusState().listeners.size
}

/**
 * Starts a lightweight server-side ticker (once per process) that detects
 * scheduled tag phase transitions & reminder lead-time crossings and broadcasts
 * `schedule.transition` over SSE even when no manual mutations happen.
 */
export function ensureScheduleTicker(
  computeFingerprint: () => Promise<{
    readonly fingerprint: string
    readonly affectedSlugs: ReadonlyArray<string>
  }>,
  intervalMs = 15_000,
): void {
  const state = getBusState()
  if (state.ticker) return

  const timer = setInterval(() => {
    if (state.listeners.size === 0) return
    void computeFingerprint()
      .then(({ fingerprint, affectedSlugs }) => {
        if (
          state.lastScheduleFingerprint !== null &&
          state.lastScheduleFingerprint !== fingerprint
        ) {
          publishMeshEvent({
            type: 'schedule.transition',
            reason: 'schedule:boundary',
            componentSlugs: affectedSlugs,
          })
        }
        state.lastScheduleFingerprint = fingerprint
      })
      .catch(() => {
        // Non-fatal: retry on next tick
      })
  }, intervalMs)

  // Never block process shutdown (tests / CLI)
  if (typeof timer.unref === 'function') {
    timer.unref()
  }
  state.ticker = timer
}

export function stopScheduleTicker(): void {
  const state = getBusState()
  if (state.ticker) {
    clearInterval(state.ticker)
    state.ticker = null
  }
}
