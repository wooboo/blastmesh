import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createStore, type Store } from './client'

export interface TestStore {
  readonly store: Store
  readonly dbPath: string
  readonly cleanup: () => void
}

/** Creates an isolated temporary SQLite database with separate reader and writer connections. */
export async function createTestStore(options?: {
  readonly runSeed?: boolean
}): Promise<TestStore> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blastmesh-test-'))
  const dbPath = path.join(dir, 'test.db')
  try {
    const store = await createStore(dbPath, {
      runSeed: options?.runSeed ?? false,
    })
    return {
      store,
      dbPath,
      cleanup: () => {
        store.close()
        fs.rmSync(dir, { recursive: true, force: true })
      },
    }
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw err
  }
}
