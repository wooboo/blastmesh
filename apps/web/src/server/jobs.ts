import { and, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'
import type { Store, TxDb } from '@/db/client'

/** The owner of a round that is unfinished for this long is taken to be gone. */
export const ROUND_LEASE_MS = 60_000
/** A start further in the future than this was made before the clock was set back. */
const CLOCK_BACK_SLACK_MS = 60_000
/** Timers jitter by a few ms; without slack every second round would be skipped. */
const INTERVAL_SLACK = 0.9

export interface Round {
  readonly name: string
  readonly run: number
  readonly nowMs: number
}

/** Starts the next round of a job if it is due. Of several processes only one gets it. */
export async function startRoundTx(
  tx: TxDb,
  store: Store,
  name: string,
  everyMs: number,
): Promise<Round | null> {
  const { t } = store
  const nowMs = await store.dialect.now(tx)
  const nowIso = new Date(nowMs).toISOString()
  const dueBefore = new Date(nowMs - Math.floor(everyMs * INTERVAL_SLACK)).toISOString()
  const staleBefore = new Date(nowMs - ROUND_LEASE_MS).toISOString()
  const futureAfter = new Date(nowMs + CLOCK_BACK_SLACK_MS).toISOString()

  await tx.insert(t.backgroundJobs).values({ name }).onConflictDoNothing()
  const [row] = await tx
    .update(t.backgroundJobs)
    .set({
      run: sql`${t.backgroundJobs.run} + 1`,
      startedAt: nowIso,
      finished: false,
    })
    .where(
      and(
        eq(t.backgroundJobs.name, name),
        or(
          isNull(t.backgroundJobs.startedAt),
          and(eq(t.backgroundJobs.finished, true), lte(t.backgroundJobs.startedAt, dueBefore)),
          and(eq(t.backgroundJobs.finished, false), lte(t.backgroundJobs.startedAt, staleBefore)),
          gt(t.backgroundJobs.startedAt, futureAfter),
        ),
      ),
    )
    .returning({ run: t.backgroundJobs.run })

  return row ? { name, run: Number(row.run), nowMs } : null
}

/** False when another process took the round over: the caller must then save nothing. */
export async function finishRoundTx(
  tx: TxDb,
  store: Store,
  round: Round,
): Promise<boolean> {
  const { t } = store
  const nowMs = await store.dialect.now(tx)
  const [row] = await tx
    .update(t.backgroundJobs)
    .set({
      finished: true,
      succeededAt: new Date(nowMs).toISOString(),
    })
    .where(
      and(
        eq(t.backgroundJobs.name, round.name),
        eq(t.backgroundJobs.run, round.run),
        eq(t.backgroundJobs.finished, false),
      ),
    )
    .returning({ run: t.backgroundJobs.run })
  return row !== undefined
}

/** Ends a failed round, so that the next one starts after the normal interval. */
export async function releaseRound(store: Store, round: Round): Promise<void> {
  await store.transaction(async (tx) => {
    const { t } = store
    await tx
      .update(t.backgroundJobs)
      .set({ finished: true })
      .where(
        and(
          eq(t.backgroundJobs.name, round.name),
          eq(t.backgroundJobs.run, round.run),
          eq(t.backgroundJobs.finished, false),
        ),
      )
  })
}

/** Reads the last successful round time together with the database clock. */
export async function readJobSucceededAt(
  store: Store,
  name: string,
): Promise<{ readonly succeededAt: string | null; readonly nowMs: number }> {
  const { db, t } = store
  const [row] = await db
    .select({ succeededAt: t.backgroundJobs.succeededAt })
    .from(t.backgroundJobs)
    .where(eq(t.backgroundJobs.name, name))
  const nowMs = await store.dialect.now(db)
  return { succeededAt: row?.succeededAt ?? null, nowMs }
}
