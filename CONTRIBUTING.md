# Contributing

Requirements: Node.js 24 and `pnpm` 12. `pnpm install` also installs the Git hook that checks commit messages.

Before you push:

```bash
pnpm check:deprecations && pnpm build && pnpm typecheck && pnpm test
```

With `TEST_DATABASE_URL` set to a PostgreSQL 18 server whose account may create databases, `pnpm test` uses that server in place of PGlite, and `pnpm --filter @blastmesh/web test:replicas` tests two built servers on it. CI runs both.

`scripts/test-kubernetes.sh <web image> <probe image>` tests `deploy/kubernetes` on a throwaway `kind` cluster with PostgreSQL 18 (strict validation, HTTP and ping checks, pod deletion under traffic without lost alerts, rolling restart, and database outage recovery). CI runs it on pull requests that touch the manifests, Dockerfiles, startup/shutdown, health, database, alerts, or probe code.

## Commit messages

Commits and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, in the imperative, starting with a lowercase letter. They decide the next version and become its changelog, so write the summary for someone who runs BlastMesh.

| Type | Next version in 0.x | In the changelog |
|---|---|---|
| `feat` | minor, 0.1.0 → 0.2.0 | yes |
| `fix`, `perf`, `revert` | patch, 0.1.0 → 0.1.1 | yes |
| `deprecate` | patch | yes, under "Deprecations" |
| Any type with `!`, or a `BREAKING CHANGE:` footer | minor | yes, at the top |
| `docs`, `refactor`, `test`, `build`, `ci`, `style`, `chore` | no release on their own | no |

A `BREAKING CHANGE:` footer tells what to do when upgrading:

```
feat(probe)!: read targets from probe.* fields only

BREAKING CHANGE: rename the custom field "endpoint" to "probe.http.url".
```

## Compatibility

BlastMesh is alpha software. Versions 0.x.y promise no backward compatibility: a minor version may break things, a patch version should not.

Breaking something is still a decision to weigh. Compare what users have to do by hand with what keeping the old way costs in code and tests. When keeping it is cheap, deprecate it first. When it is not, break it in one go and describe the upgrade in the `BREAKING CHANGE:` footer. This covers the REST API, the SDK, environment variables, custom fields and tags with a meaning, and the exported JSON.

The database is stricter: migrations lead from every released version to the newest one, and a released migration is never edited. There is no way back, so a downgrade means restoring a backup.

### Schema changes and migrations

Rolling updates on PostgreSQL run the old and new versions of `web` side by side. A PostgreSQL migration may therefore only add things (new tables, nullable or defaulted columns, indexes). Anything the previous release still reads or writes must stay until a later release, after the code no longer uses it.

After editing `apps/web/src/db/schema.sqlite.ts` and `apps/web/src/db/schema.pg.ts`, run `pnpm db:generate` and commit the new migrations in both `apps/web/drizzle/sqlite` and `apps/web/drizzle/pg`. CI fails if generated migrations are missing or out of sync.

### Deprecating

1. Keep the old way working and put a mark next to it, on one line:

   ```ts
   // @deprecated since 0.1.0, remove in 0.3.0: use probe.icmp.host
   ```

   Leave at least one minor version in between, so here 0.2.x still works.
2. If people can notice the use at run time, log a warning with the replacement, once per start.
3. Commit it as `deprecate(scope): ...`.

### Removing

`pnpm check:deprecations` lists the planned removals. It fails once the version reaches the one in a mark, and that blocks the pull request of that release. Then remove the old code in a commit with `!`, or move the date if it is still needed.

## Releases

All packages share one version, and the tags look like `v0.1.0`.

1. After every push to `main`, [release-please](https://github.com/googleapis/release-please) opens or updates a pull request with the next version and `CHANGELOG.md`. CI runs on it, and both images are built and started.
2. Merge that pull request to release. You can edit the changelog first: change `CHANGELOG.md` on its branch and the description of the pull request, which becomes the release notes. The next push to `main` overwrites such edits, so do it right before merging.
3. The workflow tags the commit, creates a draft release, builds the images for `amd64` and `arm64` and starts each of them. Only then does it publish `ghcr.io/wooboo/blastmesh-web` and `ghcr.io/wooboo/blastmesh-probe` with the tags `0.1.0`, `0.1` and `latest`, and the release itself.

If building the images fails for a passing reason, rerun the failed jobs. If the code is at fault, delete the draft and fix it in the next version.

To choose a version by hand, put `Release-As: 0.5.0` in the footer of a commit.
