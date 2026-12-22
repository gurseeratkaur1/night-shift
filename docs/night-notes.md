# Night notes

| Task | Status | Summary | Open points |
|---|---|---|---|
| 0. Foundation and contracts | done | Workspace, `packages/contracts` with samples, `packages/pglab`, internal types, `OPEN-FOR-YUVRAJ.md`. `pnpm check` and `pnpm test:coverage` pass on the laptop | Not checked: install and `pnpm check` from a clean clone on Windows. See below |
| 1. Bench app | todo | | |
| 2. Grower | todo | | |
| 3. Timekeeper | todo | | |
| 4. Skeptic | todo | | |
| 5. Harvester | todo | | |
| 6. Forger | todo | | |
| 7. Realism | todo | | |
| 8. One real app | todo | | |

## Task 0

**Open**

- `pnpm install && pnpm check` from a clean clone on Windows was not run: this session may not install packages.
  A person can run it. The GitHub checks do the same on Linux after the next push, so look at them first.

**Choices made**

- `pglab` keeps its data in `.cache/pglab/`. Starting on a folder with a running server restarts that server, so only
  one of our commands can use a folder at a time. Tests use their own temporary folders.
- `synchronous_commit` is on. With it off, a force-killed Postgres lost the last commits, and the recovery test caught it.
  `fsync` is off, as the plan says.
- `autovacuum` is off, because it would disturb timings and block template copies. Worlds must run `VACUUM (ANALYZE)`
  themselves, as Task 2 step 6 says.
- `pglab` connects to the `postgres` database of our own server only to create, copy and drop `gp_*` databases.
- Added to the plan's `pglab` API: `server.url(db)`, `server.settingsHash` and `server.capturedPlans(db)`. The last one
  returns the auto_explain plans logged since `captureStatements(db, true)`.
- Internal types: the request pack and `gp.target.json` are in `packages/harvester`, the growth plan in `packages/grower`,
  the shape profile in `packages/realism`. Later tasks may refine them.
- ESLint ignores `.night/`. It holds this laptop's automation and is not in git.

**Watch**

- Memory load on the laptop was above 90% during the tests. Free some before Task 3 takes timings.
