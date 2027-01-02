# Working on BlastMesh

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before you commit. Commit messages are Conventional Commits, and a Git hook and CI check them. In a fresh checkout or worktree run `pnpm install` first.
- Users see the summaries of `feat`, `fix`, `perf`, `deprecate` and `revert` commits in the changelog.
- Before you change or remove something users rely on, weigh the cost of keeping it. Deprecate with a `@deprecated since X, remove in Y: use Z` mark when that is cheap, and use `!` with a `BREAKING CHANGE:` footer when it is not.
- Never edit versions, `CHANGELOG.md` or `.release-please-manifest.json` by hand. Release-please does it.
- Never edit a migration in `apps/web/drizzle/sqlite` or `apps/web/drizzle/pg` that was released. Add a new one (and run `pnpm db:generate`).
- This repository is public: no host names, addresses or tokens of a real installation in code, tests, docs or commits.
- The user interface and the docs are in English.
