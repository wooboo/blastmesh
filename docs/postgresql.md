# PostgreSQL and multiple replicas

BlastMesh runs on SQLite by default and on PostgreSQL 18 when `DATABASE_URL` is set. Both backends share one set of queries and every application feature. With PostgreSQL, multiple replicas of `web` run concurrently without a fixed leader, and losing a replica loses no alert.

| `DATABASE_URL` | Database | Replicas of `web` |
| --- | --- | --- |
| unset or empty | SQLite at `DATABASE_PATH` | 1 |
| `postgres://…` or `postgresql://…` | PostgreSQL 18 | 1 or more |

## Data access: Drizzle with one set of queries

All queries are written once. Only the table definitions (`schema.sqlite.ts`, `schema.pg.ts`), the migrations (`drizzle/sqlite`, `drizzle/pg`), and a small `Store` implementation differ per database:

```ts
interface Store {
  db: ReadDb                                         // read-only Drizzle query builder
  t: Tables                                          // pgTable definitions (SQLite store casts once)
  transaction: <A>(f: (tx: TxDb) => Promise<A>) => Promise<A>
  snapshot: <A>(f: (tx: ReadDb) => Promise<A>) => Promise<A>
  dialect: { now; usedBytes; isUniqueViolation }     // what SQL cannot express the same way
  liveUpdates: { send; listen; stop } | null         // NOTIFY and LISTEN, null on SQLite
  close: () => Promise<void>                         // SQLite also folds the WAL on process exit
}
```

A prototype with Drizzle 0.45.4 verified that the same queries produce identical results on `better-sqlite3` and PostgreSQL (`PGlite`): booleans, JSON, upserts, `returning`, rollback, aggregates, and 50 concurrent transactions. A compile-time type check verifies that both table definitions expose the same row types. Query code is typed against the PostgreSQL tables, and one cast in the SQLite `Store` covers the SQLite side.

Rejected alternatives:

- **Two repositories**: roughly 2,800 lines of queries duplicated and prone to drift.
- **Kysely or Effect SQL**: both fit two dialects, but every query, schema, and migration would have needed a rewrite.
- **Drizzle 1.0**: still a release candidate with a different migration format.

### Dialect details and serialization

- **Asynchronous queries**: all database calls use `await` rather than synchronous `better-sqlite3` methods.
- **SQLite transactions**: Drizzle's own transaction wrapper on `better-sqlite3` rejects `async` callbacks. The SQLite `Store` runs `BEGIN IMMEDIATE` itself and serializes writers through an in-process queue. Reads outside a transaction use a second connection so they never see uncommitted work.
- **Single-writer serialization on PostgreSQL**: many write paths depend on serialized writes — duplicate-edge checks, preventing deletion of the last graph, `ensureTag`, claiming one alert delivery per recipient, `changeRetention`, and flushing buffered checks. Rather than adding per-table row locks and retry loops, `store.transaction` on PostgreSQL acquires `pg_advisory_xact_lock(<constant>)` under `READ COMMITTED`, and queues in-process writes onto one pool connection so waiting transactions do not exhaust the pool. Write transactions set `idle_in_transaction_session_timeout` to 30 s so a vanished server cannot hold the lock indefinitely. BlastMesh writes lightly (~460–490 status reports/s measured on PostgreSQL 18), so both databases share the same serialization rules without lock-order hazards or serialization retries.
- **Portable SQL**: `INSERT OR IGNORE` uses `ON CONFLICT DO NOTHING`, integer division uses `floor` (PostgreSQL rounds casts), counts and sums convert with `mapWith(Number)`, and affected-row checks use `returning`.
- **PostgreSQL column types**: `double precision` for floats, `bigint` (number mode) for Unix timestamps, `boolean`, `jsonb` for Drizzle JSON-mode columns, identity columns for auto-increment IDs, and `text COLLATE "C"` on all text columns so sorting and comparisons match SQLite regardless of server locale.
- **Deterministic map order**: automatic graph layout depends on component and dependency order. Because PostgreSQL moves rows on update, queries explicitly order components by `slug` and dependencies by insertion order (`rowid`, added by the initial PostgreSQL migration).
- **Migrations and seeding**: migrations run on start under a session-level advisory lock on one connection, followed by seeding in one transaction, so replicas starting at the same time produce one schema and one set of sample data. CI checks both schema parity and that `pnpm db:generate` produces no uncommitted diff.
- **Foreign keys**: older SQLite migrations did not create foreign keys from components, tags, custom fields, and dependencies to their graph, though PostgreSQL does. Write paths verify the graph explicitly (`requireGraphTx`) so both backends answer a deleted graph the same way.
- **Coherent reads**: multi-query views run inside `store.snapshot`, which uses `REPEATABLE READ, READ ONLY` without taking the write lock on PostgreSQL and the serialized transaction on SQLite. Nested `transaction` and `snapshot` calls are rejected on both.

## Multiple replicas

Every replica of `web` runs the same code. There is no fixed leader.

### Alerts without duplicates

Two mechanisms prevent duplicate alerts across replicas:

1. **One evaluation per round.** A row in `background_jobs` tracks the round number. A replica starts a round with a conditional `UPDATE` that only one replica can win, then saves new states and outbox rows in one transaction that succeeds only if the round still holds its number:

   ```sql
   UPDATE background_jobs SET run = run + 1, started_at = now(), finished = false
    WHERE name = 'alerts' AND (finished AND <interval passed> OR <started over 60 s ago>) RETURNING run;
   -- evaluate, then in one transaction:
   UPDATE background_jobs SET finished = true WHERE name = 'alerts' AND run = :mine; -- 0 rows: discard
   ```

   A replica that dies is replaced after 60 s. A slow replica sees a newer round number and discards its work. Timestamps come from the database clock, so node clock skew does not matter.

2. **One sender per delivery.** Pending rows in `alert_deliveries` are claimed for 2 minutes (`ATTEMPT_TIMEOUT_MS` is 90 s so an attempt finishes well before its claim expires). Claims run inside `store.transaction` so two replicas cannot claim two messages for the same recipient and channel at once. Each recipient and channel sends one message at a time, oldest first; a failed delivery waits for its retry without blocking newer messages. Marking a delivery as `sent` always wins, whereas a late failure is ignored once the claim has moved on or the message was already sent.

**Crash window after external acceptance.** If a replica dies after a provider accepts a message and before the database marks it `sent`, another replica resends it rather than losing the alert:

| Channel | Duplicate handling |
| --- | --- |
| ntfy | Reuses the delivery ID in `sequence_id` (ntfy 2.16+ replaces the earlier notification). |
| Email | Reuses `<delivery-id@domain>` in `Message-ID` so mail systems that deduplicate recognize the retry. |
| Telegram | Shown twice; the Bot API has no deduplication key. |

Verified with five processes against PostgreSQL 18: 20 rounds yielded 19 committed results and 1 discarded late result, 19 distinct messages, and nothing left unsent; killing two processes right after sending caused exactly those two messages to be sent twice.

### Shared state and coordination

| Concern | Single replica (SQLite) | Multiple replicas (PostgreSQL) |
| --- | --- | --- |
| Live browser updates | In-process event bus | Each change sends `pg_notify` after commit; every replica holds a `LISTEN` connection and refreshes connected browsers on reconnect. |
| Buffered check writes | Flushed every 60 s | Flushed every 5 s per replica; history rollups lag 2 minutes so late flushes are included. |
| History rollups and pruning | Rounds in `background_jobs` | The same, so one replica does each round. |
| Graceful shutdown | `SIGTERM` closes SSE streams and stops timers; in-flight requests get 5 s (`SERVER_SHUTDOWN_TIMEOUT`) and deliveries finish, then `beforeExit` flushes buffered checks and folds the WAL. | The same, and `LISTEN` ends first and the pool closes last. |
| Telegram one-time join codes | Stored in `telegram_codes` | Stored in `telegram_codes` with database time (`dialect.now`) so any replica can verify them. |
| Session signing | Optional `SESSION_SECRET` (random per process) | `SESSION_SECRET` is required at startup so every replica validates the same cookies. |
| Alert health in `/healthz` | Reads `background_jobs` | Reads `background_jobs` so every replica reflects the last round run by any replica. |

On SQLite, the round coordination adds roughly one tenth to disk writes compared to uncoordinated timers.

## Kubernetes

Plain manifests live in [`deploy/kubernetes`](../deploy/kubernetes) and are applied with Kustomize (`kubectl apply -k deploy/kubernetes`). A Helm chart is deferred until deployment complexity justifies one.

- **Probes on `web`**: `GET /livez` answers `200` without touching the database (liveness), while `GET /healthz` checks the database and alert loop (readiness). During a database outage, pods leave the Service without restarting in a loop.
- **Probes on `probe`**: `GET /healthz` returns `503` after three consecutive failed sync cycles when `web` or PostgreSQL is unreachable. Readiness uses `GET /healthz`, while liveness uses a TCP check on port `3001` so an outage never triggers CrashLoopBackOff restarts.
- **Shutdown and rolling updates**: `web` runs with `maxUnavailable: 0`, `maxSurge: 1`, a 5 s `preStop` sleep (so Service endpoints stop routing before `SIGTERM` closes the listener), and `terminationGracePeriodSeconds: 120` (covering `preStop`, a 90 s alert attempt timeout, and the final check flush). `PodDisruptionBudget` sets `maxUnavailable: 1`, which also allows node drains with a single replica.
- **Single probe**: `probe` runs 1 replica with `strategy.type: Recreate` so two probes never check targets concurrently. Because Debian's `iputils-ping` carries `cap_net_raw=ep` and the container sets `allowPrivilegeEscalation: false`, `probe` keeps `NET_RAW` in the bounding set and sets the safe sysctl `net.ipv4.ping_group_range: "1000 1000"` so UID 1000 can execute `ping` over unprivileged ICMP sockets.
- **Additive PostgreSQL migrations**: rolling updates run the old and new versions of `web` side by side. PostgreSQL migrations must therefore only add structures; dropping or renaming anything the previous release used waits for a later release.

## Limits

- **No full-installation migration between SQLite and PostgreSQL**: `GET /api/graph/export` and `POST /api/v1/graph/import` transfer the graph (components, tags, custom fields, dependencies, events, and tag schedules), not history, alert recipients, settings, subscriptions, or node positions.
- **Connection pooler mode**: PostgreSQL must be reached directly or through a pooler in **session mode**. Transaction pooling breaks both advisory locks and `LISTEN`.
- **Post-commit `NOTIFY`**: `pg_notify` runs right after commit rather than inside the transaction because event payloads are built from the saved result across about 30 call sites. A replica killed between commit and notify leaves browsers on other replicas without that update until the next event. Alerts do not rely on `NOTIFY`.
- **Telegram deduplication**: a crash between Telegram accepting a message and BlastMesh recording `sent` delivers that message twice.
