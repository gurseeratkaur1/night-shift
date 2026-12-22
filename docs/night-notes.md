# Night notes

| Task | Status | Summary | Open points |
|---|---|---|---|
| 0. Foundation and contracts | done | Workspace, `packages/contracts` with samples, `packages/pglab`, internal types, `OPEN-FOR-YUVRAJ.md`. `pnpm check` and `pnpm test:coverage` pass on the laptop | Not checked: install and `pnpm check` from a clean clone on Windows. See below |
| 1. Bench app | done | `bench/apps/orders`, eight repairs in `bench/repairs/`, `bench/expected.json`. The app's tests pass on the original and on every repair. `pnpm check` and `pnpm test:coverage` pass on the laptop | Labels were timed on rough stand-ins for `whale` and `wide` only. Task 3 checks them properly |
| 2. Grower | todo | | |
| 3. Timekeeper | todo | | |
| 4. Skeptic | todo | | |
| 5. Harvester | todo | | |
| 6. Forger | todo | | |
| 7. Realism | todo | | |
| 8. One real app | todo | | |

## Task 1

**Measured** on hand-made databases with 1 million orders, items and sessions (size 200), 250,000 users, and 20,000
(`whale`) or 200,000 (`wide`) customers. The `whale` customer owns 20% of the orders. These are rough: they were not
built by the Grower, and the laptop was short of memory. Times are for the whole HTTP request, in ms.

| Request | World | Original | Repaired |
|---|---|---|---|
| `GET /reports/top-customers` | wide | 23,400 (one run) | 90 |
| `GET /customers/:id/orders` | whale | 670 to 2,300 | 190 (index), 220 (group) |
| `GET /customers/:id/orders` | wide | 1,900 | 2 |
| `GET /customers/:id/related` | whale | 20,300 (one run) | 125 |
| `GET /products/busiest` | both | 1,200 | 95 |
| `GET /export` | whale | 960 | 200 (batch), 235 (one query) |
| `GET /sessions` | both | 4,400 | 144 |
| `GET /sessions/all` | both | 9,000 | needs a person |
| The four harmless look-alikes | both | 25 at most after the first request | |

**Not checked:** `popular_few` and `even`, although `expected.json` names them for two endpoints. If Task 3 disagrees with
a label, find out why first. Do not edit `expected.json` just to match.

**For the next tasks**

- `/export` returns at most 2,000 orders. At size 1, the test customer of the `ties` variant needs more than 2,000 orders,
  with a tie across the cut-off.
- The `related` problem needs order dates spread over months. Orders on one day pair up, so a short period makes the
  original far slower, and it may pass `baseTimeoutMs`.
- `GET /customers/:id/orders` in `whale` took 0.7 s in one run and 2.3 s in another. The likely cause is whether
  `orders` was still in `shared_buffers`: a table over a quarter of that size is not cached by a full scan. The
  Timekeeper should bring every copy into the same state before timing.
- `spawnCommand` in `packages/harvester` starts the commands of `gp.target.json`. On Windows, npm and pnpm are `.cmd`
  files, which Node refuses to start directly. Killing such a command kills `cmd.exe` and not its children, so the
  Timekeeper needs a way to stop the whole tree. The bench app starts `node` directly and has no such problem.
- `git apply` in a subfolder of another repository skips every file and still exits 0. Set `GIT_CEILING_DIRECTORIES`,
  as `bench/test/orders-app.ts` does, or check the result.
- `packages/grower` will need `@gp/pglab` and `pg` in its `package.json`.

**Left behind:** `.cache/tune/` holds the scratch script and Postgres folder of these measurements, about 1 to 3 GB. Its
server is stopped, and git ignores the folder. Deleting it was refused because nobody was there to approve it. A person
can delete it.

**Choices made**

- The app is its own pnpm project with its own lockfile, so a copy anywhere installs offline from the pnpm store. The
  lockfile was written from the entries in our root lockfile, because installing is blocked in these sessions.
- It uses pnpm's `hoisted` layout. The normal layout needs links, which the sandbox refuses.
- `/export` takes `?customerId=`, because the plan wants it to show in `whale`. Yuvraj's version may differ.
- `orders.customer_id` has an index for paid orders only. Without it, `top-customers` would scan the whole table once
  per customer and never finish. `/customers/:id/orders` cannot use that index, which is its planted problem.
- `bench/` is not a workspace package. Its tests import our packages by path, so no install was needed.
- `expected.json` also lists the write endpoints, as `leave_it_alone`. `shownBy` names the worlds that must show a problem.
- One shell command that would have made the patches with Git was refused, as nobody was there to approve it. The patches
  were written as files instead, and the tests apply each one.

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
