# BlastMesh

Self-hosted open-source dependency and downtime impact map for multi-team engineering organizations.

> **Alpha.** Versions 0.x.y may change without backward compatibility. Breaking changes and deprecations are listed in the [release notes](https://github.com/wooboo/blastmesh/releases), so read them before you upgrade.

Teams register the components they own, connect them with dependencies by **impact** (`hard`, `partial`, `performance`, `soft`), report unplanned outages, and publish planned maintenance or releases. Users watch the components they care about and immediately see animated upstream impact paths flowing into their applications.

## Features in this skeleton

- **Interactive dependency mesh (`/`)**: Dagre-laid-out React Flow graph. Active outages and planned downtimes animate distinctly along affected dependency edges toward watched components (with `prefers-reduced-motion` support). The toolbar on the map picks which nodes, events and links to show. Search and filters are beside the map on a wide screen and above it on a phone.
- **Finding your way in a large graph**: the search box (press `/`) looks through names, tags, hosts, teams, custom fields and descriptions, with filters by health, tag, host and team. Opening a result shows the component with what it needs above and what needs it below, one, two or all steps away; a tap moves on to a neighbour. Lines show every dependency between the components on screen, and dependency tags filter them; the path from a match to the component stays, in grey. "Show on the map" narrows the map instead. All of it is in the URL. "Runs on" uses dependencies with the tag `hosts`.
- **History (`/history`)**: tags and properties of many components over time, on one time axis. Choose the components, the tags and properties, and the period; components that never had a chosen tag in that period can be hidden, and so can everything that stayed the same. The search on the map and a component's neighbourhood link to it. How long it is kept is set in Settings; see [History storage](#history-storage).
- **Planned & active calendar (`/calendar`)**: chronological list of active outages, planned downtimes, and releases showing which of your watched components are affected.
- **Alerts (`/alerts`)**: open incidents, recipients, and delivery history for ntfy, email, and Telegram. See [Alerts](#alerts).
- **Component registry (`/components`)**: view and register system components and dependencies.
- **OIDC-only auth + dev token + RBAC**: delegates production authentication to any OpenID Connect provider (no local user database) and maps groups into `admin`, `component_owner`, and `user` roles. Local development uses `DEV_AUTH_TOKEN`.
- **Kubernetes / AKS ready**: multi-stage `Dockerfile`, `GET /livez` (liveness) and `GET /healthz` (readiness) probes.

## Stack & Fit Decisions

Agreed during project bootstrap (see also [`docs/origin.md`](docs/origin.md)):

| Concern | Decision | Verdict | Reason |
|---|---|---|---|
| Language | TypeScript 7 (`strict`, no `any`) | **keep** | Strong types for dependency graphs, impact propagation, and OIDC RBAC. |
| Runtime & package manager | Node.js 24 + `pnpm` | **swap** *(from Bun)* | Standard Node/pnpm workflow for OSS contributors and Docker/K8s images. |
| Framework | TanStack Start (React 19, Router, Nitro) | **keep** | Full-stack SSR, file-based routing, server functions, and HTTP routes (`/healthz`, OIDC callbacks). |
| Database | SQLite (`better-sqlite3`) or PostgreSQL 18 (`pg`) via Drizzle ORM | **keep** | SQLite stays the zero-dependency default; set `DATABASE_URL` to use PostgreSQL with the same queries (see [`docs/postgresql.md`](docs/postgresql.md)). |
| Styling & components | Tailwind CSS v4 + shadcn/ui + `lucide-react` | **keep** | Accessible semantic UI with full ownership of components. |
| Graph visualization | React Flow (`@xyflow/react`) + Dagre | **add** | Powers the primary interactive dependency mesh and animated impact propagation. |
| Domain logic & validation | Effect v4 (`Context.Service`, `Layer`, `Schema`) | **keep** | Typed errors, testable DI layers, and single-source schemas for forms, server functions, and URL params. |
| i18n | English-only UI | **drop** *(Paraglide)* | Simpler OSS onboarding for now; can be reintroduced later if multi-language UI is needed. |
| Agent access (MCP) | — | **drop** *(for skeleton)* | Deferred until core domain and external integration points (e.g. ServiceNow Change Requests) settle. |
| URL state | Route per view + query-string filters | **keep** | Sharing links to an outage or filtered mesh in chat reproduces the exact view. |
| Dark mode & theming | Light / Dark / System (single neutral palette) | **trim** *(drop 3–4 palettes)* | Status colors carry operational meaning; one neutral palette with light/dark keeps severity unambiguous. |

## Monorepo Structure

- **`apps/web` (`@blastmesh/web`)**: TanStack Start web app, SQLite / PostgreSQL + Drizzle backend, interactive dependency mesh, tag/custom-field rules (including graph-computed fields & tags), JSON export/import, and REST API:
  - `GET /api/v1/nodes`, `GET /api/v1/nodes/:slug`, `PATCH /api/v1/nodes/:slug` (read/write node `customFields` and `tags` / `addTags` / `removeTags`)
  - `POST /api/v1/nodes`, `DELETE /api/v1/nodes/:slug`, `POST /api/v1/edges` (admin only)
  - `PUT` / `DELETE /api/v1/nodes/:slug/graphs/:graph` (admin only; puts a node on a graph or takes it off, see [Several graphs](#several-graphs))
  - `POST /api/v1/nodes/:slug/checkin` (result of a job, see [Check-ins](#check-ins))
  - `POST /api/v1/nodes/:slug/probe-status` (idempotent status tag + metrics update for probes)
  - `GET /api/v1/edges`, `PATCH /api/v1/edges/:id` (read/write edge `impact`, `customFields` and `tags`)
  - `GET /api/v1/alerts` (open incidents and recent notifications, without recipients), `POST /api/v1/alerts/send-test?recipient=default` (admin only)
  - `GET /api/graph/export`, `POST /api/v1/graph/import` (full portable graph JSON sync)
- **`packages/sdk` (`@blastmesh/sdk`)**: Zero-dependency TypeScript SDK (`createBlastMeshClient`) for reading/writing node & edge properties, tags, probe statuses, and full graph JSON.
- **`packages/probe` (`@blastmesh/probe`)**: Headless uptime monitoring worker built on `@blastmesh/sdk`. Reads nodes from BlastMesh, probes the custom fields `probe.http.url`, `probe.tcp.address` (`host:port`) or `probe.icmp.host`, and updates status tags (`probe.status.up`, `probe.status.degraded`, `probe.status.down`) and latency metrics back on the graph.

## Getting Started (Local Development)

Requirements: Node.js 24+ and `pnpm` 12+.

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). On first start, BlastMesh runs Drizzle migrations automatically and seeds a sample banking ecosystem unless `BLASTMESH_SEED=false`.

To run the headless uptime prober against your local BlastMesh instance (set the custom field `probe.http.url` on any node in the UI or via JSON):

```bash
pnpm build
BLASTMESH_URL=http://127.0.0.1:3000 DEV_AUTH_TOKEN=dev-local-token pnpm start:probe
# Or run a single pass and exit (useful for Kubernetes CronJobs):
BLASTMESH_URL=http://127.0.0.1:3000 DEV_AUTH_TOKEN=dev-local-token pnpm probe:once
```

## Several graphs

A graph is a view. It shows the components you add to it, each at its own place, and the dependencies between them. Everything else exists once for the whole installation: components with their slug, status, history and alerts, dependencies, tags, and custom fields.

- **Adding**: "Add Node" on the map creates a component or takes an existing one. The details of a component list its graphs, add it to others and remove it from them.
- **Dependencies**: every graph that shows two components shows all dependencies between them, and a change is visible everywhere. Two components may have several dependencies, also with the same impact, each with its own tags, fields and description.
- **Impact** says what happens to the target when the source is down. `hard`: it is down too. `partial`: a part of its features is down. `performance`: it is slower. `soft`: nothing, though fewer users may reach it, as with a search engine or a page that links to it.
- **Outages** that the probe finds or somebody reports spread over all dependencies except `soft` ones, whatever graph you look at. If `db` takes down `cache`, and `cache` takes down `app`, a graph with only `app` shows it as affected, and its details name the components that are not on that graph.
- **Removing**: a component taken off a graph keeps its dependencies and still alerts, even on no graph at all. Components lists all of them. "Delete component" deletes it everywhere.
- **API**: `GET /api/v1/nodes` and `GET /api/v1/edges` return everything, and `?graph=<slug>` only what one graph shows. With `?graph=`, the requests for one node answer 404 unless that graph has it.
- **Import** makes one graph show what the file has. It updates components, tags and custom fields that exist already, on other graphs too. Components that the file leaves out are deleted, unless another graph has them.

## Check-ins

Jobs that nothing can probe, such as backups, report their own result. Give the node a deadline in the custom field `checkin.max_age_minutes`, then call after every run:

```bash
curl -X POST https://blastmesh.example.com/api/v1/nodes/nightly-backup/checkin \
  -H "Authorization: Bearer $BLASTMESH_CHECKIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"status": "ok", "durationSeconds": 420}'
```

`status` is `ok` or `fail`, and `message` is optional. A node goes down when a job reports `fail` or when no check-in arrives in time. A node that never checked in is measured from its creation. The probe skips these nodes.

A job that belongs to a component, such as the backup of a service, needs no node of its own. Set `checkin.<job>.max_age_minutes` on the component (`<job>` in `snake_case`) and add `?job=<job>` to the request:

```bash
curl -X POST "https://blastmesh.example.com/api/v1/nodes/cloud/checkin?job=offsite_backup" ...
```

A component can have several jobs, listed at the top of its details. A failing or missing one gives the component a tag that alerts, but the component stays up, is still probed, and nothing downstream counts as affected. While the component or its `hard` upstream is down, that outage explains its jobs.

Set `checkin.<job>.tag` to choose the tag of a failing job, or send `tag` with a failed report, for example when only some findings of a scan are urgent. The first job creates `job.failing` (the default), `backup.failing`, `vulnerability.exploited` and `vulnerability.likely`; any other node tag works too. The tag decides the [level](#alerts) of the alert.

When one run reports for several components, such as a backup of many databases, give the run a job of its own and set `checkin.<job>.upstream` to it (`<slug>#<job>`) on every other component. If the run dies, only the run alerts: it explains the jobs that are overdue because of it. A job that reports `fail` always alerts itself. Report the run first.

`BLASTMESH_CHECKIN_TOKEN` is accepted by this endpoint only. Do not hand `BLASTMESH_API_TOKEN` to jobs: it is an admin token.

## Database

BlastMesh supports **SQLite** (default, **one replica of `web`**) and **PostgreSQL 18** (**one or more replicas of `web`**; see [`docs/postgresql.md`](docs/postgresql.md)).

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection URL (`postgres://…` or `postgresql://…`). When unset or empty, BlastMesh uses SQLite. |
| `DATABASE_PATH` | Path to the SQLite file (default `./data/blastmesh.db`, or `/data/blastmesh.db` in the container). Ignored when `DATABASE_URL` is set. |
| `SESSION_SECRET` | Random 32+ byte secret for signing session cookies. **Required** when `DATABASE_URL` is set; the server refuses to start without it. |
| `BLASTMESH_SEED` | Seeds the sample banking graph when the database is empty. Set to `false` in production. |

### PostgreSQL requirements

- When running several replicas of `web`, every replica must share the same `SESSION_SECRET` and all other configuration (auth, tokens, alert channels and timing, `DATABASE_URL`, `TZ`, `BLASTMESH_PUBLIC_URL`). Replicas coordinate alert evaluation, alert delivery, history rollups, Telegram join codes, and live browser updates through PostgreSQL.
- Use TLS for any non-local connection, for example:
  ```text
  DATABASE_URL=postgresql://blastmesh:password@db.example.com:5432/blastmesh?sslmode=verify-full
  ```
  The certificate is always checked, with `sslmode=require` too. For a private CA, mount its certificate and add `&sslrootcert=/path/to/ca.crt`.
- Connect to the server directly or through a pooler in session mode. Transaction pooling breaks both the advisory lock that protects migrations/writes and the `LISTEN` connection used for live updates between replicas.
- The PostgreSQL account must **own its database** (or have `CREATE` privilege on the database and `public` schema) so BlastMesh can create the `drizzle` migration schema and apply migrations on start.
- To try PostgreSQL locally with Docker Compose:
  ```bash
  docker compose -f docker-compose.postgres.yml up
  ```

### Backups and switching databases

Migrations run automatically on start and only lead forward, so back up before upgrading:

- **PostgreSQL**: back up with `pg_dump` (no downtime needed) and restore into an empty database with `pg_restore`:
  ```bash
  pg_dump --format=custom --file=blastmesh.dump "$DATABASE_URL"
  pg_restore --no-owner --dbname="$NEW_DATABASE_URL" blastmesh.dump
  ```
  With `sslmode=verify-full` and a public CA, these tools also need `&sslrootcert=system` in the URL.
- **SQLite**: stop BlastMesh so the WAL is folded into the single database file and copy `/data/blastmesh.db`, or take a live copy with `better-sqlite3`:
  ```bash
  docker compose exec web node -e "require('better-sqlite3')('/data/blastmesh.db').backup('/data/backup.db')"
  ```

There is no migration tool that moves a full installation (history, alert recipients, settings, subscriptions, or node positions) between SQLite and PostgreSQL. To move the graph itself (components, tags, custom fields, dependencies, events, and tag schedules), export the graph JSON (`GET /api/graph/export`) from one database and import it (`POST /api/v1/graph/import` or the UI) into the other.

## History storage

Admins set in **Settings → History** how long each level is kept. The defaults:

| Level | Kept for |
| --- | --- |
| The measurement of every check, such as its latency | 2 days |
| Averages of 5 minutes, with the lowest and highest value | 14 days |
| Averages of 1 hour | 90 days |
| Averages of 1 day (UTC) | 365 days |
| The status of every check | 2 days |
| Changes of tags and properties, with their exact time | 365 days |

Changes are recorded as they happen, so once the statuses of single checks expire, their changes remain. A status shares the row of its measurement, and the row goes when both have expired. A component that never stops changing keeps its newest 20,000 changes. With 40 measured components checked every 30 seconds, a full year takes about 35 MB.

The tables are laid out to write little: checks are collected in memory and written in one transaction (once a minute on SQLite, every 5 seconds per replica on PostgreSQL), the time leads the key, so new rows go to the end and expired ones leave as one block, and no row is changed later. SQLite uses the freed pages again, so the file stops growing, but it does not shrink. A crash loses at most the checks still buffered in memory, never a change.

## Alerts

The server evaluates all components every 15 seconds, with or without a browser open. State and unsent messages are kept in the database, so a restart neither repeats nor loses an alert.

- **Timing**: an alert goes out after 3 minutes down, a recovery after 1 minute of stable health, a reminder every 24 hours.
- **Tags**: alerts are defined on node tags. In Settings, give a tag the level critical, warning or information, and every component that has it alerts at that level, whether the tag was set by hand, by a job, by a schedule or by a computed rule. The map shows these tags on the components.
- **Levels**: an outage has the level of its tag (`probe.status.down`, a warning by default). The outage of a component with the tag `critical`, or one that takes such a component down, is always critical, and so is a silent probe. Recoveries and "affected by somebody else's outage" are information. A message has the level of its most serious news.

  | Level | ntfy priority | Telegram | Reminder |
  |---|---|---|---|
  | Critical | 5 (max) | with sound | daily |
  | Warning | 3 (default) | with sound | daily |
  | Info | 2 (low) | silent | none |

  A problem that becomes more serious is reported again.

  How each ntfy priority sounds is set on the phone: `/alerts` has the steps under "Set up ntfy sounds". "Send test" sends a test of any level (`POST /api/v1/alerts/send-test?severity=critical`).
- **Incidents**: down components connected through `hard`, `partial`, or `performance` dependencies form one incident with one message, root causes first. A path may run through healthy components only over `hard` edges. A component below a down `hard` upstream is listed under that cause instead of alerting on its own. Components that join later are reported in one short update.
- **Recipients**: a component belongs to every recipient whose groups include its owner group. The default recipient, set in the environment, gets everything nobody else covers. Admins add recipients on `/alerts`. People hear about the causes they own. If they only own affected components, they get one short low-priority message.
- **Silence**: turn off "Alert when down" on a component, or give it the tag `alerts-muted`, for example for a machine that is not always on. Both also keep the outage off the map. Its failing jobs and its dependents still alert, except for jobs that are overdue while it is down. Planned downtime and active schedules of a tag with `maintenance` or `downtime` in its slug silence the component and everything downstream.
- **Probe watchdog**: if no probe result arrives for 10 minutes, one alert says so.

Each channel is optional, and several can be active at once. Every channel retries on its own with backoff for up to 3 days. If a replica crashes after a channel accepted a message and before it could be marked delivered, another replica sends it again rather than losing the alert:

- **ntfy**: sends the delivery ID in `sequence_id`. On ntfy **2.16 or newer**, clients replace the earlier notification instead of showing a duplicate (older servers ignore the field).
- **Email**: sets a fixed `Message-ID` (`<delivery-id@domain>`) so mail systems that deduplicate by Message-ID recognize the retry.
- **Telegram**: its Bot API has no deduplication key, so a crash in that narrow window may deliver the message twice.

| Variable | Meaning |
|---|---|
| `NTFY_URL` | Server and topic of the default recipient, e.g. `https://ntfy.sh/<long-random-topic>`. Anyone who knows the topic can read it. |
| `NTFY_TOKEN` | Access token, if the server needs one |
| `SMTP_HOST`, `SMTP_PORT` | Mail server. Port 587 (default) uses STARTTLS, 465 uses TLS. |
| `SMTP_USERNAME`, `SMTP_PASSWORD` | Login, if the server needs one |
| `SMTP_ALLOW_PLAINTEXT` | `true` allows an unencrypted local relay |
| `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO` | Sender, and the address of the default recipient |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Bot, and the chat of the default recipient. `/alerts` has the steps for both. |
| `ALERT_DEFAULT_NAME`, `ALERT_DEFAULT_GROUPS` | Name and comma-separated owner groups of the default recipient |
| `BLASTMESH_PUBLIC_URL` | Link in messages; falls back to the origin of `OIDC_REDIRECT_URI` |
| `TZ` | Time zone of the times in messages, e.g. `Europe/Paris` |
| `ALERTS_ENABLED` | `false` switches alerting off |
| `ALERT_DOWN_TAGS` | Tags that mean down (default `probe.status.down`). A tag of your own also needs an alert level in Settings. |
| `ALERT_INTERVAL_SECONDS`, `ALERT_GRACE_SECONDS`, `ALERT_RECOVERY_SECONDS`, `ALERT_UPDATE_SECONDS`, `ALERT_REMINDER_SECONDS`, `ALERT_PROBE_STALE_SECONDS` | Timing overrides |

**Telegram**: admins find step-by-step instructions under "Set up Telegram" on `/alerts`: creating the bot with @BotFather, then connecting a person or a group. A one-time link (valid for 15 minutes) finds the chat ID, so nobody has to call the bot API by hand. BlastMesh reads the bot's messages with `getUpdates`, so give it a bot of its own, without a webhook.

`GET /healthz` reports `alerts.status` (`ok`, `starting`, `stalled`, `disabled`, or `unknown` when the database cannot be read) and answers 503 when the alert loop has stalled or cannot be read.

## Scripts

```bash
pnpm dev          # Start @blastmesh/web dev server on port 3000
pnpm dev:probe    # Run @blastmesh/probe in watch mode
pnpm typecheck    # Run TypeScript 7 across all workspace packages
pnpm test         # Run Vitest suites across web & probe
pnpm build        # Build all packages (apps/web + packages/probe)
pnpm start:web    # Start built @blastmesh/web production server
pnpm start:probe  # Start built @blastmesh/probe headless worker
pnpm probe:once   # Run one probe cycle and exit
pnpm db:generate  # Generate Drizzle SQL migrations after schema edits
pnpm check:deprecations # List what is going to be removed, and when
```

## Docker & Kubernetes

Every [release](https://github.com/wooboo/blastmesh/releases) publishes `amd64` and `arm64` images:

- `ghcr.io/wooboo/blastmesh-web`
- `ghcr.io/wooboo/blastmesh-probe`

Run the same version of both. Tag `0.1.0` pins one release, `0.1` tracks its patches, and `latest` moves to every new release, breaking changes included. The version and commit in use appear at the top right of a wide window, at the bottom of Settings, and in `GET /healthz`.

### Docker Compose

Try both services with sample data on SQLite:

```bash
docker compose up
```

To build local changes, run `docker compose up --build`, or build each image from the monorepo root:

```bash
docker build -f apps/web/Dockerfile -t blastmesh-web:local .
docker build -f packages/probe/Dockerfile -t blastmesh-probe:local .
```

### Kubernetes

Plain manifests live in [`deploy/kubernetes`](deploy/kubernetes) (`web.yaml`, `probe.yaml`, `secret.example.yaml`, and `kustomization.yaml`). They set no namespace (`-n` decides).

**What the cluster must provide:**

- A **PostgreSQL 18** server reachable directly or through a session-mode pooler, using TLS outside localhost (see [PostgreSQL requirements](#postgresql-requirements)).
- An **Ingress with TLS** forwarding to Service `blastmesh-web` on port `3000`.

**Install:**

Copy [`deploy/kubernetes/secret.example.yaml`](deploy/kubernetes/secret.example.yaml) outside the repository, replace every placeholder, apply it, and apply the kustomization:

```bash
kubectl create namespace blastmesh
kubectl -n blastmesh apply -f secret.yaml
kubectl -n blastmesh apply -k deploy/kubernetes
```

`secret.example.yaml` is intentionally excluded from `kustomization.yaml`, so placeholders are never applied by accident. `blastmesh-web` loads all settings from the `blastmesh` Secret (`envFrom`). `blastmesh-probe` reads only `BLASTMESH_API_TOKEN` and never sees `DATABASE_URL`. Running pods keep the old values after you change the Secret, so restart both:

```bash
kubectl -n blastmesh rollout restart deployment/blastmesh-web deployment/blastmesh-probe
```

**First sign-in (OIDC):**

Production browser sign-in delegates to an OpenID Connect provider (there is no local user database). Set these keys in the `blastmesh` Secret:

- `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`
- `OIDC_REDIRECT_URI` (`https://<your-host>/api/auth/callback`)
- `OIDC_ADMIN_GROUP` and `OIDC_OWNER_GROUP` (defaults: `blastmesh-admins`, `blastmesh-owners`; adjust `OIDC_GROUPS_CLAIM` and `OIDC_SCOPES` if your provider uses different claim names)

**Replicas and database:**

- **PostgreSQL 18** supports multiple replicas of `blastmesh-web`. The manifest runs 2 replicas spread across nodes when possible, with `maxUnavailable: 0`, `maxSurge: 1`, and a `PodDisruptionBudget` with `maxUnavailable: 1`. Scale up by changing `replicas` in `web.yaml`; the next `kubectl apply` resets a count set with `kubectl scale`. Keep `blastmesh-probe` at 1 replica with strategy `Recreate` so two probes never run side by side.
- **SQLite** supports **1 replica** of `blastmesh-web` only, with a `ReadWriteOnce` volume at `/data`, `strategy.type: Recreate` (no rolling update, because two pods cannot share one SQLite file), and no `DATABASE_URL` in the Secret. Set `fsGroup: 1000` in the pod `securityContext` when the volume is not writable for UID 1000.

**Health probes:**

- `blastmesh-web` (port `3000`): liveness on `GET /livez` (returns `200` without touching the database), readiness on `GET /healthz` (returns `503` when the database or alert loop is unavailable, pulling the pod from the Service without restarting it).
- `blastmesh-probe` (port `3001`): readiness on `GET /healthz`, liveness on TCP port `3001`. `/healthz` returns `503` after three failed sync cycles when `web` or the database is unreachable, so using it for liveness would restart the probe in a loop during an outage.

**Pod Security Standards:** `blastmesh-web` meets `restricted`. `blastmesh-probe` asks for `NET_RAW`, which ping checks need and a namespace that enforces `baseline` or `restricted` refuses. There, remove `capabilities.add` from `probe.yaml`; all other checks keep working.

**Upgrading:**

Back up the database first (see [Backups and switching databases](#backups-and-switching-databases)). Update the pinned image tag in [`deploy/kubernetes/kustomization.yaml`](deploy/kubernetes/kustomization.yaml) (never use `:latest`, or replicas can run different versions) and re-apply with `kubectl -n blastmesh apply -k deploy/kubernetes`. On PostgreSQL, the rolling update runs the old and new versions side by side while draining old pods. Migrations run on start and only lead forward, so going back to an older version means restoring the backup.

## Contributing

Commit messages, compatibility and releases are described in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT — see [`LICENSE`](LICENSE).
