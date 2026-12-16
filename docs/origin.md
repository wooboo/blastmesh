# BlastMesh — Origin & Design Notes

*Spun out from Home Repo (`ideas/system-downtime-map/README.md`) on 2026-12-16.*

## Original idea (Piotr, 2026-12-16)

> Mam pomysł na nową aplikację. Aplikacja ta będzie narzędziem webowym, w którym będzie
> można monitorować downtime albo planowane prace wielu systemów, podsystemów, powiązanych
> systemów ze sobą. Case, który teraz mamy, to wiele zespołów pracuje nad swoimi kawałkami
> systemu bankowego i każdy oddzielnie zarządza swoimi relisami i w Teamsach może
> opublikuje jakąś informację o jakimś downtime, a czasami nie opublikuje. i gdy coś
> pójdzie nie tak, gdzie jest jakaś przerwa, zespoły nie wiedzą, co się dzieje. Chodzi o
> to, żeby każdy mógł zarejestrować swój swój kawałek systemu. Każdy zespoł opieguje się
> jakimś kawałkiem systemu. Ten kawałek systemu ma od zależności w innych kawałkach
> systemu. ale i też jest on zależnością w innych systemach. Musimy w tej aplikacji móc
> budować taką sieć zależności i każda zależność ma jakiś każda zależność ma jakiś typ,
> który powoduje, że jeśli jedna aplikacja nie żyje, to może druga aplikacja trochę żyje,
> w jakiś sposób wpływa na siebie. Niekoniecznie jak jedna nie żyje, to cały system nie
> żyje, po prostu jeśli jest jakiś downtime w jednej aplikacji, to jakoś on wpływa na
> drugą aplikację. I ten wpływ Trzeba było jakoś opisać w tej aplikacji i kolejna rzecz to
> planowane downtime, żeby można było zobaczyć, kiedy dana aplikacja ma planowany jakiś
> release, który niekoniecznie jest downtime'em, albo kiedy jest planowany downtime.
> Jakieś podstawowe informacje o opisie tego downtimu musimy mieć w aplikacji i wtedy
> każdy użytkownik tej aplikacji mógłbyś zarejestrować się, zarejestrować się jakieś
> notyfikacje, w których stwierdza, że interesuje go ten kawałek. całego ekosystemu i
> jeśli ktoś, jeśli ten kawałek zależy od jakiejś aplikacji, która ma planowany downtime,
> to chce to widzieć i chce też widzieć notyfikacje, kiedy jest ten downtime, kiedy jest
> planowany albo nieplanowany.

## Problem

Many teams each own a part of a large interconnected system (such as a banking platform)
and release on their own schedules. Announcements of downtime go to chat channels when
someone remembers. When something breaks, other teams cannot tell whether it is a planned
window, an upstream outage, or their own fault.

## Proposed solution

- **Components:** each team registers the piece of the system it owns.
- **Dependency graph:** a component depends on others and is a dependency of others.
  Teams build this network in the app.
- **Typed dependencies:** each edge has a type that describes how an outage upstream
  affects the dependent component. An upstream outage does not necessarily take the
  dependent down; it may degrade it.
- **Planned events:** a calendar of releases (not necessarily downtime) and planned
  downtime per component, with a basic description.
- **Unplanned events:** downtime that was not scheduled.
- **Subscriptions:** a user subscribes to a part of the ecosystem and sees, and is
  notified about, planned and unplanned events in anything that part depends on.
- **Primary view (visual dependency mesh):** the main screen is the interactive
  connection graph/network/tree with filtering and a focus on "my monitored
  components". When a node lights up with an active or planned downtime, an
  animation along the connecting edges clearly shows how that event impacts the
  user's monitored application(s), visually distinguishing unplanned vs planned
  downtime.

## Decisions (2026-12-16)

- **Open-source, self-hosted product:** **BlastMesh** (`wooboo/blastmesh`), public
  GitHub repository under the **MIT** license.
- **Packaging & deployment:** distributed as a Docker container that organizations
  deploy in their own infrastructure (e.g. AKS / Kubernetes).
- **Authentication & roles:** integrate with any OIDC provider; do not maintain a local
  user database. Local development uses a simple dev token. Role separation on top of
  OIDC: **admin**, **component owner**, and **regular user**.
- **Integration points:** provide an extensibility/integration point so adopters can
  connect their own systems—for example, pulling Change Requests (planned deployments)
  from ServiceNow (deferred for dedicated design/research later).
- **Stack choices:** Node.js + `pnpm` (no Bun for now), TypeScript 7, TanStack Start,
  SQLite (`better-sqlite3` + Drizzle ORM behind an Effect repository layer for future
  PostgreSQL support), Tailwind CSS v4, shadcn/ui + `lucide-react`, Effect v4, React
  Flow (`@xyflow/react`) + Dagre auto-layout, English-only UI for now (no Paraglide).

## Open questions (for next iterations)

- **Integration point shape:** inbound API/webhook vs pluggable adapters vs both (e.g.
  for ServiceNow Change Requests and notification channels like Teams/Slack/webhooks).
- **OIDC group/role mapping:** how per-component ownership binds to OIDC groups/claims.
- **Graph freshness:** ownership reviews or optional sync from CMDB / Backstage.
- **Event payload & release notifications:** exact fields and notification rules for
  non-downtime releases.
