# Plan: PostgreSQL and several replicas

Status: in progress — steps 1 (asynchronous data access on SQLite), 2 (job rounds and delivery claims on SQLite), 3 (PostgreSQL with one replica), and 4 (several replicas) are built; Kubernetes manifests remain planned.

## Goal

- PostgreSQL as an alternative to SQLite, chosen by configuration. SQLite stays the default and keeps every feature.
- With PostgreSQL, several replicas of `web` can run at once, for example in Kubernetes. Losing one loses no alert.
- Not a goal: moving the data of an installation from one database to the other. The JSON export moves the graph itself (components, tags, fields, dependencies, events, schedules), but not history, alert recipients, settings, subscriptions or positions.

| `DATABASE_URL` | Database | Replicas of `web` |
| --- | --- | --- |
| not set | SQLite at `DATABASE_PATH` | 1 |
| `postgres://…` | PostgreSQL | 1 or more |

## Data access: stay with Drizzle, one set of queries

Queries are written once. Only the tables, the migrations and a small `Store` differ per database:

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

A prototype with Drizzle 0.45.4 ran the same code on better-sqlite3 and PostgreSQL (PGlite) with equal results: booleans, JSON, upserts, `returning`, rollback, aggregates, and 50 concurrent transactions. A type check proves that both table definitions give the same row types. From step 3 on the query code is typed against the PostgreSQL tables, and one cast in the SQLite `Store` covers the rest.

Rejected:

- **Two repositories**: about 2,800 lines of queries twice, and they would drift apart.
- **Kysely or Effect SQL**: they suit two dialects, but every query, the schema and the migrations would have to be rewritten.
- **Drizzle 1.0**: still a release candidate with another migration format. Upgrade later, apart from this work.

### What changes in the queries

- Everything becomes asynchronous: `await query` instead of `.all()`, `.get()` and `.run()`.
- Drizzle's own transaction on better-sqlite3 rejects asynchronous functions. The SQLite `Store` runs `BEGIN IMMEDIATE` itself and lets one writer in at a time. Reads outside a transaction use a second connection, so that they never see unfinished work.
- **One writer at a time on PostgreSQL too.** Beyond updating a single component row (`changeComponent` / `changeDependency`), many paths rely on serialized writes: preventing duplicate edges, keeping the last graph from being deleted, `ensureTag`, claiming one message per recipient, `changeRetention`, and flushing waiting checks. Rather than adding per-table row locks (`lockRow`) and retry loops, `store.transaction` on PostgreSQL acquires `pg_advisory_xact_lock(<constant>)` under `READ COMMITTED`, and within a process transactions also take turns through the same small queue as on SQLite (one pool connection for writing, avoiding pool exhaustion while waiting). Write transactions set `idle_in_transaction_session_timeout` to 30 s so a vanished server cannot hold the lock indefinitely. BlastMesh writes little (~460–490 status reports/s measured on PostgreSQL 18), so both databases share the exact same serialization rules without lock-order hazards or serialization retries.
- `INSERT OR IGNORE` becomes `ON CONFLICT DO NOTHING`, `CAST(x AS INTEGER)` gets a `floor` (PostgreSQL rounds), counts and sums are cast to numbers (`mapWith(Number)`), and `changes` becomes `returning`.
- PostgreSQL columns: `double precision` for `real`, `bigint` (mode number) for Unix seconds, `boolean`, `jsonb` for the columns already in JSON mode, identity columns for auto-increment ids, and `text COLLATE "C"` for all text so sorting and comparisons match SQLite regardless of server locale.
- The automatic layout of the map follows the order of components and dependencies. PostgreSQL moves a row with each update, so the queries name the order that SQLite has always had: components by slug, dependencies as they were added (`rowid`, which the first PostgreSQL migration adds to that one table).
- Migrations live in `drizzle/sqlite` and `drizzle/pg`. PostgreSQL starts with one initial migration of the current schema and runs migrations under the same advisory lock (session-level, on one connection), followed by seeding in a single transaction so simultaneous starts produce one schema and one set of sample data. CI checks both schema parity and that `pnpm db:generate` produces no uncommitted diff.
- The released SQLite migrations never created the foreign keys from components, tags, custom fields and dependencies to their graph, although the schema declares them. PostgreSQL has them. Writes check the graph themselves (`requireGraphTx`), so both answer a deleted graph the same way.
- A view that needs several queries reads them in `store.snapshot`: `REPEATABLE READ, READ ONLY` without taking the write lock on PostgreSQL, and the same serialized transaction on SQLite. Nested `transaction` and `snapshot` calls are rejected on both.

## Several replicas

Every replica runs the same code; there is no fixed leader.

### Alerts without duplicates

Without coordination, two places would duplicate a message: each replica would evaluate the alerts, and each would send what is waiting.

**1. One evaluation per round.** A row in `background_jobs` holds the number of the round. A replica starts a round with one conditional `UPDATE`, which only one can win. It saves the new states and the messages in one transaction, which succeeds only if the round still has its number:

```sql
UPDATE background_jobs SET run = run + 1, started_at = now(), finished = false
 WHERE name = 'alerts' AND (finished AND <interval passed> OR <started over 60 s ago>) RETURNING run;
-- evaluate, then in one transaction:
UPDATE background_jobs SET finished = true WHERE name = 'alerts' AND run = :mine;  -- 0 rows: discard everything
```

A replica that dies is replaced in the next round after 60 s. One that was only slow finds another number and discards its result. The time always comes from the database, so clocks of the nodes do not matter.

**2. One sender per message.** The outbox exists already (`alert_deliveries`). A sender claims a message for 2 minutes (an attempt that takes longer than 90 s counts as failed), sends it, and marks it. SQLite lets one writer in at a time; PostgreSQL also needs a lock, because two senders could otherwise claim two messages for the same recipient at once. Messages for one recipient and channel go out one at a time, oldest first: nothing is claimed while another pending message for that recipient and channel is claimed. A message that failed waits for its retry and does not block newer ones, so one refused message cannot hold up later alerts for three days. Marking a message as delivered always wins (any status, whoever holds the claim), whereas a late failure is ignored once the claim has moved on or the message was sent.

**3. What remains.** If a replica dies after the service accepted a message and before it is marked, nobody can know whether it went out. BlastMesh sends it again, because a repeated alert is better than a lost one. The repetition is made harmless where the channel allows it:

| Channel | Repeated message |
| --- | --- |
| ntfy | The same `sequence_id` (ntfy 2.16 or newer), so the app replaces the notification |
| Email | The same `Message-ID` (`<delivery-id@domain>`), which many mail systems recognize |
| Telegram | Shown twice: its API has no key against repetition |

Tested with five processes against PostgreSQL 18: 20 rounds gave 19 saved results and 1 discarded late one, 19 distinct messages, none unsent. Two processes were killed right after sending, and exactly those two messages went out twice.

### Everything else kept in memory

| Single replica | Several replicas |
| --- | --- |
| Live updates reach only browsers of the same process | Each event also goes out with `NOTIFY` right after the commit of the change, and each replica has one connection with `LISTEN`. Whenever that connection is made again, all browsers reload, because events were missed. (done) |
| Checks wait in memory for up to a minute | Averages wait 2 minutes so late checks count; on PostgreSQL each replica also writes its waiting checks every 5 s, while SQLite stays once a minute. (done) |
| Averages and deletion of old rows | Rounds in `background_jobs`, like the alerts. (done) |
| The last checks are flushed asynchronously on `beforeExit` after `SIGTERM` closes the HTTP server | On `SIGTERM`, open browser streams close and background timers/listener stop so in-flight requests and deliveries finish, then `beforeExit` writes the last checks and closes the store cleanly on both databases. (done) |
| One-time codes for Telegram | Stored in the `telegram_codes` table with database time (`dialect.now`), since any replica can be asked. (done) |
| `SESSION_SECRET` may be missing (random per process) | Required with PostgreSQL; the server refuses to start without it. (done) |
| State of the alert engine in `/healthz` | Read from `background_jobs`, so each replica knows about the last round of any; `/livez` answers 200 without touching the database. (done) |
| Migrations and sample data on start | Under an advisory lock, so replicas starting together wait. (done) |

`NOTIFY` runs after the change and not in its transaction, because the code that publishes an event builds it from the saved result, in about 25 places. A replica killed between the two leaves the browsers of the others without that change until the next event. Alerts never depend on it.

### Kubernetes

- `/livez` answers while the process works. `/healthz` also needs the database and is for readiness, so a database outage does not restart every pod.
- Rolling updates run the old and the new version together for a moment. Migrations for PostgreSQL may therefore only add things; what the previous version still uses goes one release later.
- The probe keeps one replica. Kubernetes restarts it, and BlastMesh already warns when its results stop coming.
- The repository gets plain manifests (Deployment with two replicas, Service, disruption budget, probe) in `deploy/kubernetes`. PostgreSQL itself is the user's. A Helm chart can follow when someone needs it.
- `LISTEN` needs a direct connection or a pooler in session mode. This goes into the README.

## Steps

Each is a pull request that leaves `main` releasable.

1. **Asynchronous data access, still SQLite only (done).** `Store`, `changeComponent`, `changeDependency`, and coherent graph reads. The largest and riskiest step, and the one that existing installations notice, so it gets a release of its own.
2. **Job rounds and delivery claims, still SQLite only (done).** `background_jobs` rounds, outbox claims, history maintenance rounds and database-backed alert health.
3. **PostgreSQL with one replica (done).** Tables (`schema.pg.ts` with `text COLLATE "C"`), single-writer advisory lock (`pg_advisory_xact_lock`), `Store.snapshot` (`REPEATABLE READ, READ ONLY`), initial migration, `DATABASE_URL`, required `SESSION_SECRET`. All tests run on both databases (PGlite locally, PostgreSQL 18 in CI). The smoke test of the image runs on both.
4. **Several replicas (done).** Live updates (`Store.liveUpdates` via `pg_notify` / `LISTEN` + browser reconnect refresh), `telegram_codes` table, `/livez`, 5 s check flush on PostgreSQL, clean shutdown with open streams, `sequence_id` and `Message-ID`, database-clock schedule evaluation in alerts, and the two-replica CI suite (`test:replicas`).
5. **Kubernetes.** Manifests and documentation; the README states which combination is supported.

## Done when

- [x] The same tests pass on SQLite and PostgreSQL.
- [x] A test in CI (`test:replicas`) starts two replicas, a PostgreSQL server and a fake ntfy. It takes components down, kills the replica that evaluates, and expects every alert once. A second case kills a sender between sending and marking, and expects the same `sequence_id` twice.
- [x] A hundred simultaneous check-ins through two replicas lose no result.
- [x] A change made through one replica appears in a browser connected to the other, also after the database connection was cut, and replicas survive a database outage (`/healthz` 503, `/livez` 200) and recover without a restart.
- [x] A session from one replica works on the other, and a Telegram code made on one can be checked on the other.
- [x] On SQLite the image and the configuration stay as they are, and the amount written to disk stays about the same (the rounds add about a tenth).
- [ ] Plain Kubernetes manifests and deployment docs are in place (step 5).
