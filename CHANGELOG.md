# Changelog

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
