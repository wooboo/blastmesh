import { describe, expect, it, vi } from 'vitest'
import { bindRealtimeStream, type IncomingEventPayload, type RealtimeEventSource } from './realtime'

function makeFakeEventSource() {
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>()
  let closed = false

  const source: RealtimeEventSource = {
    onopen: null,
    onerror: null,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)!.add(fn)
    },
    removeEventListener: (type, fn) => {
      listeners.get(type)?.delete(fn)
    },
    close: () => {
      closed = true
    },
  }

  return {
    source,
    isClosed: () => closed,
    listenerCount: () =>
      Array.from(listeners.values()).reduce((sum, set) => sum + set.size, 0),
    emitOpen: () => source.onopen?.({} as Event),
    emitError: () => source.onerror?.({} as Event),
    emitEvent: (type: string, data: unknown) => {
      for (const fn of listeners.get(type) ?? []) {
        fn({ data: typeof data === 'string' ? data : JSON.stringify(data) } as MessageEvent)
      }
    },
  }
}

describe('bindRealtimeStream', () => {
  it('does not trigger a reconnect refresh on the initial connection, and refreshes once after a drop', () => {
    const fake = makeFakeEventSource()
    const states: Array<boolean> = []
    const events: Array<IncomingEventPayload> = []
    const onReconnect = vi.fn()

    const unbind = bindRealtimeStream(fake.source, {
      onConnectedChange: (c) => states.push(c),
      onEvent: (e) => events.push(e),
      onReconnect,
    })

    // First connect (both onopen and initial 'connected' frame fire).
    fake.emitOpen()
    fake.emitEvent('connected', { id: 0, type: 'connected', reason: 'stream:open' })
    expect(onReconnect).not.toHaveBeenCalled()
    expect(states.at(-1)).toBe(true)

    // Normal domain event.
    fake.emitEvent('mesh.updated', { id: 1, type: 'mesh.updated', componentSlugs: ['api'] })
    expect(events).toEqual([{ id: 1, type: 'mesh.updated', componentSlugs: ['api'] }])
    expect(onReconnect).not.toHaveBeenCalled()

    // Connection drops (e.g., replica stopped), then reconnects to another replica.
    fake.emitError()
    expect(states.at(-1)).toBe(false)

    fake.emitOpen()
    fake.emitEvent('connected', { id: 0, type: 'connected', reason: 'stream:open' })
    expect(states.at(-1)).toBe(true)
    expect(onReconnect).toHaveBeenCalledTimes(1)

    // A second drop + reconnect refreshes again.
    fake.emitError()
    fake.emitOpen()
    expect(onReconnect).toHaveBeenCalledTimes(2)

    unbind()
    expect(fake.isClosed()).toBe(true)
    expect(fake.listenerCount()).toBe(0)
  })
})
