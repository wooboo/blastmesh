# Changelog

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
