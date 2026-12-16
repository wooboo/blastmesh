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
  nextId: number
  listeners: Set<RealtimeListener>
  tickerStarted: boolean
  lastScheduleFingerprint: string | null
}

const GLOBAL_BUS_KEY = '__blastmesh_realtime_bus__'

function getBusState(): RealtimeBusState {
  const g = globalThis as Record<string, unknown>
  if (!g[GLOBAL_BUS_KEY]) {
    g[GLOBAL_BUS_KEY] = {
      nextId: 1,
      listeners: new Set<RealtimeListener>(),
      tickerStarted: false,
      lastScheduleFingerprint: null,
    } satisfies RealtimeBusState
  }
  return g[GLOBAL_BUS_KEY] as RealtimeBusState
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
    timestamp: new Date().toISOString(),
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
  if (state.tickerStarted) return
  state.tickerStarted = true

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
}
