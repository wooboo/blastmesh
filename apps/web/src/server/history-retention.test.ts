import { Effect } from 'effect'
import { expect, it } from 'vitest'
import { createDatabase } from '@/db/client'
import { KEPT_SAMPLES } from '@/domain/history'
import { makeSqliteRepo } from './repo'

it('drops old measurements but keeps the changes between them', async () => {
  const { db } = createDatabase(':memory:', { runSeed: true })
  const repo = makeSqliteRepo(db)
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)
  const component = (await run(repo.listComponents()))[0]!
  const record = (key: string, tagsAdded: ReadonlyArray<string>, i: number) =>
    run(
      repo.recordComponentHistory({
        componentId: component.id,
        kind: 'probe',
        actor: 'probe',
        tagsAdded,
        tagsRemoved: [],
        fieldChanges: [{ key, before: i, after: i + 1 }],
      }),
    )
  await record('probe.result.latency_ms', [], -1)
  await new Promise((r) => setTimeout(r, 5))
  await record('probe.result.http_status', ['probe-down'], 0)
  await new Promise((r) => setTimeout(r, 5))
  for (let i = 0; i < KEPT_SAMPLES + 20; i++) await record('probe.result.latency_ms', [], i)

  const kept = await run(repo.listComponentHistory(component.id, 3000))
  expect(kept).toHaveLength(KEPT_SAMPLES + 1)
  expect(kept.at(-1)?.tagsAdded).toEqual(['probe-down'])

  const { entries, recordedFrom } = await run(repo.listHistoryOfComponents([component.id], null))
  expect(entries[0]?.tagsAdded).toEqual(['probe-down'])
  expect(recordedFrom.get(component.id)).toBe(entries[0]?.createdAt)
})
