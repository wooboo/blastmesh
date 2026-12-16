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

interface IncomingEventPayload {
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

    const handleConnected = () => {
      setConnected(true)
    }

    const handleDomainEvent = (ev: MessageEvent) => {
      setConnected(true)
      try {
        const parsed = JSON.parse(String(ev.data)) as IncomingEventPayload
        scheduleRefresh(parsed)
      } catch {
        scheduleRefresh({})
      }
    }

    source.addEventListener('connected', handleConnected)
    for (const evtType of EVENT_TYPES) {
      source.addEventListener(evtType, handleDomainEvent)
    }

    source.onopen = () => {
      setConnected(true)
    }

    source.onerror = () => {
      setConnected(false)
    }

    const handleVisibility = () => {
      if (!document.hidden && pendingRefreshRef.current) {
        flushInvalidate()
      }
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      source.removeEventListener('connected', handleConnected)
      for (const evtType of EVENT_TYPES) {
        source.removeEventListener(evtType, handleDomainEvent)
      }
      source.close()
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
