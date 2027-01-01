import { createStore, type Store } from './client'

export interface TestStore {
  readonly store: Store
  readonly cleanup: () => void
}

/** Creates an isolated temporary SQLite database via createStore(':memory:'). */
export async function createTestStore(options?: {
  readonly runSeed?: boolean
}): Promise<TestStore> {
  const store = await createStore(':memory:', {
    runSeed: options?.runSeed ?? false,
  })
  return {
    store,
    cleanup: () => store.close(),
  }
}
