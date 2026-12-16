# BlastMesh

Self-hosted open-source dependency and downtime impact map for multi-team engineering organizations.

Teams register the components they own, connect them with **typed dependencies** (`hard`, `degraded`, `async`, `deployment`), report unplanned outages, and publish planned maintenance or releases. Users watch the components they care about and immediately see animated upstream impact paths flowing into their applications.

## Features in this skeleton

- **Interactive dependency mesh (`/`)**: Dagre-laid-out React Flow graph with URL-synced search, team filter, focus modes (`All` / `Monitored` / `Impacted`), and event filters (`All events` / `Outages` / `Planned`). Active outages and planned downtimes animate distinctly along affected dependency edges toward watched components (with `prefers-reduced-motion` support).
- **Planned & active calendar (`/calendar`)**: chronological list of active outages, planned downtimes, and releases showing which of your watched components are affected.
- **Component registry (`/components`)**: view and register system components and typed dependencies.
- **OIDC-only auth + dev token + RBAC**: delegates production authentication to any OpenID Connect provider (no local user database) and maps groups into `admin`, `component_owner`, and `user` roles. Local development uses `DEV_AUTH_TOKEN`.
- **Kubernetes / AKS ready**: multi-stage `Dockerfile` and `GET /healthz` probe.

## Stack & Fit Decisions

Agreed during project bootstrap (see also [`docs/origin.md`](docs/origin.md)):

| Concern | Decision | Verdict | Reason |
|---|---|---|---|
| Language | TypeScript 7 (`strict`, no `any`) | **keep** | Strong types for dependency graphs, impact propagation, and OIDC RBAC. |
| Runtime & package manager | Node.js 24 + `pnpm` | **swap** *(from Bun)* | Standard Node/pnpm workflow for OSS contributors and Docker/K8s images. |
| Framework | TanStack Start (React 19, Router, Nitro) | **keep** | Full-stack SSR, file-based routing, server functions, and HTTP routes (`/healthz`, OIDC callbacks). |
| Database | SQLite (`better-sqlite3` + Drizzle ORM) | **keep** *(Postgres-ready)* | Zero-dependency self-hosted start; all queries live behind one Effect `BlastMeshRepo` layer so adding PostgreSQL for multi-replica K8s is isolated to `src/db/`. |
| Styling & components | Tailwind CSS v4 + shadcn/ui + `lucide-react` | **keep** | Accessible semantic UI with full ownership of components. |
| Graph visualization | React Flow (`@xyflow/react`) + Dagre | **add** | Powers the primary interactive dependency mesh and animated impact propagation. |
| Domain logic & validation | Effect v4 (`Context.Service`, `Layer`, `Schema`) | **keep** | Typed errors, testable DI layers, and single-source schemas for forms, server functions, and URL params. |
| i18n | English-only UI | **drop** *(Paraglide)* | Simpler OSS onboarding for now; can be reintroduced later if multi-language UI is needed. |
| Agent access (MCP) | — | **drop** *(for skeleton)* | Deferred until core domain and external integration points (e.g. ServiceNow Change Requests) settle. |
| URL state | Route per view + query-string filters | **keep** | Sharing links to an outage or filtered mesh in chat reproduces the exact view. |
| Dark mode & theming | Light / Dark / System (single neutral palette) | **trim** *(drop 3–4 palettes)* | Status colors carry operational meaning; one neutral palette with light/dark keeps severity unambiguous. |

## Monorepo Structure

- **`apps/web` (`@blastmesh/web`)**: TanStack Start web app, SQLite + Drizzle backend, interactive dependency mesh, tag/custom-field rules (including graph-computed fields & tags), JSON export/import, and REST API:
  - `GET /api/v1/nodes`, `GET /api/v1/nodes/:slug`, `PATCH /api/v1/nodes/:slug` (read/write node `customFields` and `tags` / `addTags` / `removeTags`)
  - `POST /api/v1/nodes/:slug/probe-status` (idempotent status tag + metrics update for probes)
  - `GET /api/v1/edges`, `PATCH /api/v1/edges/:id` (read/write edge `customFields` and `tags`)
  - `GET /api/graph/export`, `POST /api/v1/graph/import` (full portable graph JSON sync)
- **`packages/sdk` (`@blastmesh/sdk`)**: Zero-dependency TypeScript SDK (`createBlastMeshClient`) for reading/writing node & edge properties, tags, probe statuses, and full graph JSON.
- **`packages/probe` (`@blastmesh/probe`)**: Headless uptime monitoring worker built on `@blastmesh/sdk`. Reads nodes from BlastMesh, probes `endpoint` (`http://`, `https://`, `ping://` / `icmp://`, `tcp://host:port`) or `ping_host` (ICMP ping), and updates status tags (`probe-up`, `probe-degraded`, `probe-down`) and latency metrics back on the graph.

## Getting Started (Local Development)

Requirements: Node.js 24+ and `pnpm` 12+.

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). On first start, BlastMesh runs Drizzle SQLite migrations automatically and seeds a sample banking ecosystem unless `BLASTMESH_SEED=false`.

To run the headless uptime prober against your local BlastMesh instance (set the `endpoint` custom field URL on any node in the UI or via JSON):

```bash
pnpm build
BLASTMESH_URL=http://127.0.0.1:3000 DEV_AUTH_TOKEN=dev-local-token pnpm start:probe
# Or run a single pass and exit (useful for Kubernetes CronJobs):
BLASTMESH_URL=http://127.0.0.1:3000 DEV_AUTH_TOKEN=dev-local-token pnpm probe:once
```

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
```

## Docker & Kubernetes / AKS

Run both `web` and `probe` locally with Docker Compose:

```bash
docker compose up --build
```

Or build individual images from the monorepo root:

```bash
docker build -f apps/web/Dockerfile -t blastmesh-web:local .
docker build -f packages/probe/Dockerfile -t blastmesh-probe:local .
```

Configure Kubernetes liveness and readiness probes against `GET /healthz` on both `@blastmesh/web` (port `3000`) and `@blastmesh/probe` (port `3001`).

## License

MIT — see [`LICENSE`](LICENSE).
