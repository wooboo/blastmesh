# Changelog

## [0.4.0](https://github.com/wooboo/blastmesh/compare/v0.3.0...v0.4.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **web:** a dependency has an `impact` in place of a `type`. Existing ones are translated: `degraded` is now `partial`, `async` is `performance`, and `deployment` is `soft`. Nothing passes over a `soft` dependency any more, not even a release, so change the impact of an old `deployment` dependency if you want to see releases behind it. Planned downtime passes over `performance` as planned downtime, not as a delay. The REST API, the SDK and the graph JSON still accept and return `type` next to `impact`; it is deprecated and will be removed in 0.6.0. Update the server before the SDK, because an older server does not know `impact`.
* the probe and the alerts no longer read the names replaced in 0.1.0. Rename them before the update; the log of the 0.3.0 probe names the components with old fields. Custom fields: `endpoint` is now `probe.http.url`, `probe.tcp.address` or `probe.icmp.host`, `ping_host` is `probe.icmp.host`, `probe_expected_status` is `probe.http.expected_status`, and `probe_timeout_ms` is `probe.http.timeout_ms`, `probe.tcp.timeout_ms` or `probe.icmp.timeout_ms`. Instead of `PROBE_ENDPOINT_FIELD` and `PROBE_PING_FIELD` set `PROBE_HTTP_URL_FIELD`, `PROBE_TCP_ADDRESS_FIELD` or `PROBE_ICMP_HOST_FIELD`. The tag `probe-down` no longer means an outage: if `PROBE_TAG_UP`, `PROBE_TAG_DEGRADED` and `PROBE_TAG_DOWN` come from the old `.env.example`, remove them, restart the probe, point computed tags to `probe.status.up`, `probe.status.degraded` and `probe.status.down`, and delete the tags `probe-up`, `probe-degraded` and `probe-down` in Settings. To keep `probe-down` instead, set `ALERT_DOWN_TAGS` to `probe.status.down,probe-down`. Scripts that report `probe_checked_at`, `probe_error` or `probe_http_status` must send `probe.result.checked_at`, `probe.result.error` and `probe.result.http_status`.

### Features

* stop reading the field and tag names replaced in 0.1.0 ([#15](https://github.com/wooboo/blastmesh/issues/15)) ([a22ae15](https://github.com/wooboo/blastmesh/commit/a22ae15d9aa06803c891fe23a6109cc7906bd818))
* **web:** add and edit properties of components and dependencies on the map ([#13](https://github.com/wooboo/blastmesh/issues/13)) ([6949923](https://github.com/wooboo/blastmesh/commit/694992353233d130a784998e01ef6187923cba41))
* **web:** say what an outage does to each dependent component ([#16](https://github.com/wooboo/blastmesh/issues/16)) ([8ef646a](https://github.com/wooboo/blastmesh/commit/8ef646a243d279c7247dcece36e3e2d3708248e4))

## [0.3.0](https://github.com/wooboo/blastmesh/compare/v0.2.1...v0.3.0) (2027-01-02)


### ⚠ BREAKING CHANGES

* **web:** components, dependencies, tags and custom fields are common to all graphs. Back up the database first, and with several replicas on PostgreSQL stop all of them before the update. If two graphs had a component with the same slug, the oldest graph keeps it and the other becomes `<slug>-<graph>`, so change it in your check-ins and scripts. Tags and custom fields with the same name become one, as the oldest graph had them, with the most serious alert level. `GET /api/v1/nodes` and `GET /api/v1/edges` return every graph unless you add `?graph=<slug>`, and `/api/v1` answers 404 for an unknown graph where it used the default graph before. An import also changes the components, tags and custom fields that other graphs show.

### Features

* add Kubernetes manifests for several replicas ([#11](https://github.com/wooboo/blastmesh/issues/11)) ([946ad83](https://github.com/wooboo/blastmesh/commit/946ad83fc126e1c1e5fbcbefc4f20a1518bd9637))
* **web:** run several replicas on PostgreSQL ([#10](https://github.com/wooboo/blastmesh/issues/10)) ([bec1430](https://github.com/wooboo/blastmesh/commit/bec1430371fa324aff74a3d9996d868a0c5acd72))
* **web:** share components and their dependencies between graphs ([#12](https://github.com/wooboo/blastmesh/issues/12)) ([d15970f](https://github.com/wooboo/blastmesh/commit/d15970f64bda23f2fe914a59ea64d7637209b688))
* **web:** support PostgreSQL as an alternative to SQLite ([#8](https://github.com/wooboo/blastmesh/issues/8)) ([93bb89e](https://github.com/wooboo/blastmesh/commit/93bb89e5d82ace4efe254d0434266ee70edcb3b9))

## [0.2.1](https://github.com/wooboo/blastmesh/compare/v0.2.0...v0.2.1) (2027-01-01)


### Bug fixes

* **web:** claim background jobs and alerts so that two servers do not repeat them ([#6](https://github.com/wooboo/blastmesh/issues/6)) ([df061e1](https://github.com/wooboo/blastmesh/commit/df061e1215896d39b903dee75be0d4ebe2201441))

## [0.2.0](https://github.com/wooboo/blastmesh/compare/v0.1.0...v0.2.0) (2027-01-01)


### Features

* put the map tools beside the map on wide screens ([1bd028b](https://github.com/wooboo/blastmesh/commit/1bd028b803ff2c9fe460ad5cb369727e1924cf37))

## 0.1.0 (2027-01-01)

The first numbered version. Until now every installation was built from a commit, and it can move to these images with its database: migrations run on start.

BlastMesh is alpha software: versions 0.x.y may change without backward compatibility. Breaking changes and deprecations are always listed here.

### Highlights

* **Dependency map** of components with typed dependencies, where outages and planned downtimes show their way to everything they affect. Search, filters and the neighbourhood of a component keep large graphs readable.
* **Alerts** through ntfy, email and Telegram, grouped by cause, with a level for every tag.
* **Checks** by the probe over HTTP, TCP and ping, and check-ins of jobs such as backups.
* **History** of tags and properties for many components at once, with settings for how long each level of detail is kept.
* **Images** for `amd64` and `arm64`: `ghcr.io/wooboo/blastmesh-web` and `ghcr.io/wooboo/blastmesh-probe`.
* The version and commit are shown in the header, in Settings and in `/healthz`.

### Deprecations

These stop working in 0.3.0. The probe logs which components still use the fields.

* The custom fields `endpoint` and `ping_host`: use `probe.http.url`, `probe.tcp.address` or `probe.icmp.host`.
* The custom fields `probe_expected_status` and `probe_timeout_ms`: use `probe.http.expected_status` and `probe.http.timeout_ms`, `probe.icmp.timeout_ms` or `probe.tcp.timeout_ms`.
* The tag `probe-down` as a sign of an outage: use `probe.status.down`.
