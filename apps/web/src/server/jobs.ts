import { and, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'
import type { Store, TxDb } from '@/db/client'

/** Take over an unfinished round after this long, assuming the owner is gone. */
export const ROUND_LEASE_MS = 60_000
/** If the clock was set back by more than this, let the job resume right away. */
const CLOCK_BACK_SLACK_MS = 60_000
/** Timers jitter by a few ms; without slack every second round would be skipped. */
const INTERVAL_SLACK = 0.9

export interface Round {
  readonly name: string
  readonly run: number
  readonly nowMs: number
}

/**
 * Claims a round of `name` inside `tx` if it is due. Only one caller wins each round.
 */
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

/**
 * Marks `round` as succeeded. Returns false if another owner already took over.
 */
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

/**
 * Releases a failed round without recording success, so the next attempt waits for the normal
 * interval instead of the takeover lease.
 */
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
