import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { useRouter } from '@tanstack/react-router'

export type RealtimeStatus = 'live' | 'connecting' | 'paused'

export interface RealtimeContextValue {
  readonly status: RealtimeStatus
  readonly paused: boolean
  readonly togglePaused: () => void
  readonly lastEventAt: string | null
  readonly revision: number
  readonly lastComponentSlugs: ReadonlyArray<string>
}

const RealtimeContext = createContext<RealtimeContextValue>({
  status: 'connecting',
  paused: false,
  togglePaused: () => {},
  lastEventAt: null,
  revision: 0,
  lastComponentSlugs: [],
})

export function useRealtime(): RealtimeContextValue {
  return useContext(RealtimeContext)
}

export interface IncomingEventPayload {
  readonly id?: number
  readonly type?: string
  readonly reason?: string
  readonly componentSlugs?: ReadonlyArray<string>
  readonly timestamp?: string
}

const EVENT_TYPES = [
  'mesh.updated',
  'probe.updated',
  'schedule.transition',
  'event.updated',
] as const

export interface RealtimeEventSource {
  onopen: ((ev: Event) => unknown) | null
  onerror: ((ev: Event) => unknown) | null
  addEventListener: (type: string, listener: (ev: MessageEvent) => void) => void
  removeEventListener: (type: string, listener: (ev: MessageEvent) => void) => void
  close: () => void
}

/** Wires an EventSource and notifies `onReconnect` when the stream returns after being lost. */
export function bindRealtimeStream(
  source: RealtimeEventSource,
  callbacks: {
    readonly onConnectedChange: (connected: boolean) => void
    readonly onEvent: (payload: IncomingEventPayload) => void
    readonly onReconnect: () => void
  },
): () => void {
  let hasConnected = false
  let lost = false

  const markConnected = () => {
    callbacks.onConnectedChange(true)
    if (lost) {
      lost = false
      callbacks.onReconnect()
    }
    hasConnected = true
  }

  const handleConnected = () => {
    markConnected()
  }

  const handleDomainEvent = (ev: MessageEvent) => {
    markConnected()
    try {
      const parsed = JSON.parse(String(ev.data)) as IncomingEventPayload
      callbacks.onEvent(parsed)
    } catch {
      callbacks.onEvent({})
    }
  }

  source.addEventListener('connected', handleConnected)
  for (const evtType of EVENT_TYPES) {
    source.addEventListener(evtType, handleDomainEvent)
  }

  source.onopen = () => {
    markConnected()
  }

  source.onerror = () => {
    callbacks.onConnectedChange(false)
    if (hasConnected) {
      lost = true
    }
  }

  return () => {
    source.removeEventListener('connected', handleConnected)
    for (const evtType of EVENT_TYPES) {
      source.removeEventListener(evtType, handleDomainEvent)
    }
    source.onopen = null
    source.onerror = null
    source.close()
  }
}

export function RealtimeProvider({
  children,
}: {
  readonly children: React.ReactNode
}) {
  const router = useRouter()
  const [paused, setPaused] = useState(false)
  const [connected, setConnected] = useState(false)
  const [lastEventAt, setLastEventAt] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [lastComponentSlugs, setLastComponentSlugs] = useState<
    ReadonlyArray<string>
  >([])

  const pendingRefreshRef = useRef(false)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingSlugsRef = useRef<Set<string>>(new Set())

  const flushInvalidate = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const slugs = Array.from(pendingSlugsRef.current)
    pendingSlugsRef.current.clear()
    pendingRefreshRef.current = false
    setLastComponentSlugs(slugs)
    setRevision((r) => r + 1)
    void router.invalidate()
  }, [router])

  const scheduleRefresh = useCallback(
    (payload: IncomingEventPayload) => {
      setLastEventAt(payload.timestamp ?? new Date().toISOString())
      if (payload.componentSlugs) {
        for (const slug of payload.componentSlugs) {
          pendingSlugsRef.current.add(slug)
        }
      }
      if (typeof document !== 'undefined' && document.hidden) {
        pendingRefreshRef.current = true
        return
      }
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = setTimeout(() => {
        flushInvalidate()
      }, 350)
    },
    [flushInvalidate],
  )

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') {
      return
    }
    if (paused) {
      setConnected(false)
      return
    }

    const source = new EventSource('/api/v1/stream')
    const unbind = bindRealtimeStream(source, {
      onConnectedChange: setConnected,
      onEvent: scheduleRefresh,
      onReconnect: () => scheduleRefresh({}),
    })

    const handleVisibility = () => {
      if (!document.hidden && pendingRefreshRef.current) {
        flushInvalidate()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      unbind()
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
    }
  }, [paused, scheduleRefresh, flushInvalidate])

  const togglePaused = useCallback(() => {
    setPaused((prev) => {
      const next = !prev
      if (!next) {
        // Immediately sync fresh snapshot on resume
        void router.invalidate()
      }
      return next
    })
  }, [router])

  const status: RealtimeStatus = paused
    ? 'paused'
    : connected
      ? 'live'
      : 'connecting'

  return (
    <RealtimeContext.Provider
      value={{
        status,
        paused,
        togglePaused,
        lastEventAt,
        revision,
        lastComponentSlugs,
      }}
    >
      {children}
    </RealtimeContext.Provider>
  )
}
