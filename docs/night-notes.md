# Night notes

| Task | Status | Summary | Open points |
|---|---|---|---|
| 0. Foundation and contracts | done | Workspace, `packages/contracts` with samples, `packages/pglab`, internal types, `OPEN-FOR-YUVRAJ.md`. `pnpm check` and `pnpm test:coverage` pass on the laptop | Not checked: install and `pnpm check` from a clean clone on Windows. See below |
| 1. Bench app | done | `bench/apps/orders`, eight repairs in `bench/repairs/`, `bench/expected.json`. The app's tests pass on the original and on every repair. `pnpm check` and `pnpm test:coverage` pass on the laptop | Labels were timed on rough stand-ins for `whale` and `wide` only. Task 3 checks them properly |
| 2. Grower | done, except the three real schemas | `packages/grower` with `gp-grow`. All 22 worlds of the bench app are built: 4 shapes at 1, 10, 100 and 200, and 6 awkward variants at 1. Every shape gap is 0. `pnpm check` and `pnpm test:coverage` pass on the laptop | **No real schema was loaded (0 of 3), so gate G1 is not met.** The Gardener was never tried with a real model. See below |
| 3. Timekeeper | todo | | |
| 4. Skeptic | todo | | |
| 5. Harvester | todo | | |
| 6. Forger | todo | | |
| 7. Realism | todo | | |
| 8. One real app | todo | | |

## Task 2

**Not done: the three real schemas.** Their migrations are not on this laptop. The command that would have downloaded them
needed an approval, and nobody was there to give it. It was not tried in another way. The plan's stop rule for gate G1
(fewer than two real schemas) therefore applies, and as told for tonight the work goes on with the bench app.
`packages/grower/test/schemas.ts` holds hand-written stand-ins in the same styles. They say nothing about the real ones.

To finish it, a person can allow the download, or put the files into `.cache/schemas/<name>/`. These commits were current on
22 December:

| Repo | Commit | Files |
|---|---|---|
| `umami-software/umami` | `71b7be542490e6b7b342e4cf6873af592fbc1833` | 27 under `prisma/migrations/` |
| `linkwarden/linkwarden` | `df7b309f7459cc996e2df457135634b36b39262a` | 108 under `packages/prisma/migrations/` |
| `documenso/documenso` | `1af80278910157ec04783552cfeafd2ce017fbad` | 174 under `packages/prisma/migrations/` |

Then read the files, load each schema into its own `gp_src_<name>` database, and run `gp-grow` for `whale` and `wide` at 10.

**The bench worlds** are in our default Postgres folder, grown from `gp_src_orders` (the bench app after its own tests):

```
node packages/grower/src/cli.ts --db gp_src_orders --all --limit 2000
```

Running this again returns the finished worlds. Building took about 2.5 s each at size 1 (4 to 6 s for awkward), 5 to 6 s at
10, 70 to 80 s at 100 and 180 to 210 s at 200. A world of size 200 has 1 million rows in each of `users`, `orders`,
`order_items` and `sessions`, and takes about 580 MB.

**For the next tasks**

- `buildWorld()` returns the world and keeps it as the comment of its template, so template and description cannot disagree.
  `testCustomer` is the key that requests should ask for: customer 1, `acme`.
- **One customer is the giant.** The bench app's tests ask for `acme` in `/customers/:id/*`, and for `cedar` in `/export`. The
  request pack must ask for `testCustomer` in both, or `/export` will not climb in `whale`. `--customer` picks another one.
- `--limit` must be the largest `LIMIT` in the app's requests, 2000 here. The Grower does not read it from the pack yet.
- Orders spread over 730 days. `related` for the whale at size 200 then has about 270 orders a day. It was not timed.
- The `profile` world works with a shape profile file. It uses the counts per parent only, not blank rates or rows per month.

**Choices made**

- `awkward` is built at size 1 only, as the contracts say. The plan's "every world at 1, 10, 100 and 200" could mean more.
- Every growing table has 5,000 rows at size 1, users included. There are 100 customers, or 1,000 in `wide`. In `awkward`,
  tables below orders or users have 10,000, so that their counts can differ without leaving a parent empty.
- In `popular_few`, links below the customers have a softer peak: the largest parent has at most the square root of all
  children. Otherwise one order would hold a tenth of all items.
- A second link of a table, such as `orders.placed_by`, picks a parent of the same customer. Its shape is not checked.
- In the `awkward` variants other than `blanks`, empty links and texts are filled. Dates such as `revoked_at` keep their
  blanks, because a missing date often means "not yet".
- Where an app declares no foreign keys, columns named after another table's key are taken as links. Each world lists them.
- `shapeMatchMaxGap` stays 0.15. Real gaps were 0, and a deliberately wrong world had more than 0.9.
- A world in which no table grew is refused, because it has no shape to compare.
- The Gardener's model is named in `GP_GARDENER_MODEL`. Without it, the rules make the plan. Tests use a fake model.

**Packages.** `packages/grower/package.json` and `pnpm-lock.yaml` now name `@gp/contracts`, `@gp/pglab` and `@gp/realism`. The
lockfile entries were written by hand, because this session cannot create the links. Nothing comes from outside the
repository. After the next install, compare the lockfile. The Grower imports these packages by path, in
`packages/grower/src/workspace.ts`, so it works either way. Until they are linked, pnpm tries to install before each script and
waits for minutes. The checks were therefore run with `pnpm_config_verify_deps_before_run=false`, which skips only that install.

**Watch:** the whole test run took 6 to 12 minutes on the laptop, depending on its load. One test that built ten worlds in a
row hit its limit of 180 s once. It is now one test per world, with the same checks and the same limit.

**Left behind:** `.cache/grow/` holds scratch scripts, copies of the bench app and a stopped, empty Postgres folder. Git ignores
it, and a person can delete it.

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
