import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, type Store } from './client'

export interface TestStore {
  readonly store: Store
  readonly cleanup: () => void
}

/** The same store with another clock of the database. */
export const withClock = (store: Store, now: () => number): Store => ({
  ...store,
  dialect: { ...store.dialect, now: async () => now() },
})

/** Creates an isolated temporary SQLite database via createStore(':memory:'). */
export async function createTestStore(options?: {
  readonly runSeed?: boolean
  /** Replaces the clock of the database. */
  readonly now?: () => number
}): Promise<TestStore> {
  const store = await createStore(':memory:', {
    runSeed: options?.runSeed ?? false,
  })
  return {
    store: options?.now ? withClock(store, options.now) : store,
    cleanup: () => store.close(),
  }
}

/** Opens one database file twice, as two servers would. */
export async function createStorePair(
  now: () => number,
  options?: { readonly runSeed?: boolean },
): Promise<{ readonly storeA: Store; readonly storeB: Store; readonly cleanup: () => void }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-pair-'))
  const dbPath = path.join(dir, 'shared.db')
  // SQLite waits for a lock without yielding. Within one process that would also stop the other
  // store, which holds the lock, so the two take turns here.
  let tail: Promise<unknown> = Promise.resolve()
  const open = async (runSeed: boolean): Promise<Store> => {
    const store = await createStore(dbPath, { runSeed })
    return {
      ...withClock(store, now),
      transaction: (f) => {
        const run = tail.then(() => store.transaction(f))
        tail = run.catch(() => {})
        return run
      },
    }
  }
  const storeA = await open(options?.runSeed ?? false)
  const storeB = await open(false)
  return {
    storeA,
    storeB,
    cleanup: () => {
      storeB.close()
      storeA.close()
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}
