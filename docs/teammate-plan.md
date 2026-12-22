# Growing Pains: implementation plan for the teammate packages (T1 to T7)

You are Tirion, building one half of a two-person project. Yuvraj builds the other half separately.

**Which document wins when two disagree:**

1. `docs/03-CONTRACTS.md` (contracts v2) for every name, type, message, command and exit code. **Copy names exactly.**
2. `docs/TEAMMATE-HANDOFF.md` and `docs/01-SPEC-REVIEW.md` for decisions about the spec.
3. This plan, for how to build our half.
4. `Growing-Pains-Team-Spec.pdf`, which is not in the repo.

The other files in `docs/` describe Yuvraj's half. Read them for context. Do not build what they describe.

**Work on one task at a time, in order. Do not start the next task until the current task's
"Done when" list passes.**

---

## 1. What we are building

Growing Pains runs overnight. It grows a copy of an app's database, finds the API requests whose cost
climbs with the data, has Tirion repair them, and proves that each repair holds. It also slips fake
repairs into the reviewer's queue to test the reviewer.

| Side | Owner | Question it answers |
|---|---|---|
| Orchestration (Y1 to Y7) | Yuvraj | Can we stand behind this approval, even after a crash? |
| **Evidence (T1 to T7)** | **Us** | **Is this really fixed, for any shape of data?** |

We must demonstrate three things: a bad repair fails for a clear reason, a good repair passes, and the
error of our fake data is known.

### What we own

| ID | Folder | Purpose |
|---|---|---|
| T1 | `packages/grower/` | Build large databases ("worlds") in different shapes, plus the Gardener agent |
| T2 | `packages/harvester/` | Record API requests from the app's tests and replay them |
| T3 | `packages/realism/` | Shape profile script, shape match, back-test, grades, claim rules |
| T4 | `packages/timekeeper/` | Measure rows handled, queries, time and answers |
| T5 | `packages/skeptic/` | Night check, reference check, answer comparison, suggested verdict |
| T6 | `packages/forger/` | Make fake repairs and good look-alikes, and prove each one |
| T7 | `bench/` (shared) | Planted problems, real past fixes, sealed repo |
| | `packages/contracts/` | Yuvraj's package. We build a working copy tonight and drop it tomorrow for the original |
| | `packages/pglab/` (new, see 3.5) | Start, stop, copy and drop local Postgres databases |

We also write the Inspector's instructions, `packages/crew/src/inspector/instructions.md`. Yuvraj runs that agent.

**Never edit** `apps/`, `bench/sample-app/`, `packages/state/`, `packages/crew/` (except that one file),
`packages/connectors/` or `packages/fakes/`. They are Yuvraj's.

---

## 2. Deadline and cut rules

Submissions close on **Wed 23 December 2026, 11:59 PM IST**. The entry must include a log of the agents
running untouched for at least 6 hours, so the usable time ends well before the deadline.

These are targets worked back from the deadline. They are not estimates of how long the work takes.

**Tonight we build our half alone. Tomorrow both halves are combined.** Nothing in Tasks 0 to 8 may wait for
Yuvraj's code. Where our code needs the other half, use a sample message or a small local stand-in.

| Gate | By (IST) | What must be true | If it is not |
|---|---|---|---|
| G0 | Tonight, 23 Dec 00:30 | Task 0 passes and the message schemas are pushed | Push the schemas alone |
| G1 | 03:30 | Task 2: worlds built for the bench app and at least two real schemas | Fewer than two real schemas: stop and tell the user. This is the spec's stop rule |
| G2 | 07:00 | Task 4: `gp-skeptic verify` gives correct statuses on the bench app | Drop Task 8. Keep the bench app as the target |
| G3 | 10:00 | Tasks 5 and 6 work on the bench app. Our half works alone from the command line | Combine with what works. Ship the four "must" recipes only |
| G4 | 13:00 | Task 9: both halves run the full loop on the bench app | Both people work on the loop only |
| Freeze | 14:30 | No more changes except fixes for a broken run | |
| **Run** | **15:00** | **The 6-hour run starts. It ends at 21:00** | Last sensible start is 16:30 |
| Submit | 23:00 | Everything submitted | |

The 6-hour run uses one laptop, with nothing else heavy on it. The other laptop can run the realism back-test
and the benchmark meanwhile. Never compare timings taken on different laptops.

**Cut in this order when a gate slips:**

1. Second back-test dataset
2. Sealed repo
3. Real past fixes in the benchmark
4. The `profile` world for the target app
5. The "should" recipes
6. The real target app (use the bench app, and say so in the README)

**Never cut:** answer comparison at every size, `not_run` results, the shape match, or
plant confirmation. Without them the product's claims are false.

---

## 3. Decisions already made

**Agreed with contracts v2**

1. `schema` is 2, unknown keys are rejected, and every message has `producer`. Ours has `simulation: false`.
2. Sizes are 1, 10, 100 and **200**. 200 is the step beyond the target.
3. `awkward/1/base` runs with no special case active. Each special is its own variant of the world.
4. `verify` returns exactly the checks it was asked for, no more and no fewer. A check that could not run comes
   back as `not_run` with a reason. The policy decides what is asked, and the policy belongs to Yuvraj.
5. Only code sets `not_relevant`, and only with a rule named in the contracts.
6. Grade C has no `profile` world, so four shapes are required. `even` never satisfies a requirement.
7. `suggestedVerdict` is logged only. Yuvraj's `decideVerdict` decides.

**Gaps in the contracts. Build the default and list each one in `docs/OPEN-FOR-YUVRAJ.md`.**

| # | Gap | Default |
|---|---|---|
| G-1 | No message says how to install, migrate, start and test the target app | Read `gp.target.json` from the target repo at the base commit. `GP_TARGET_CONFIG` can point to another file |
| G-2 | `evidence` is relative to "the run folder", but no message names that folder | Use `GP_RUN_DIR`, or `runs/local` if it is not set |
| G-3 | "The whole catalogue" for `reference` is not listed | Every family in the table below |
| G-4 | `rank` has no label for a request that climbs but stays within budget | `leave_it_alone`, with the climb explained in `why` |
| G-5 | Exit code 3 exists only for `gp-forger` | `gp-skeptic` uses 0, 1 and 2 only |

| Catalogue part | Families |
|---|---|
| Shapes | `popular_few`, `whale`, `wide`, `even`, and `profile` if it exists, each at 10, 100 and 200, `base` |
| Odd data | `awkward/1/` with `base`, `ties`, `blanks`, `empty`, `duplicates`, `long_text` |
| Other | `wide/100/write_cost`, `seed/1/stale_answer`, `seed/1/suite` |

**Order of work.** The Skeptic comes before the Harvester, using a hand-written request pack for the bench app.
`gp-skeptic` is the main joining point, so it has to work first.

---

## 4. Environment facts

### Checked on the development laptop on 22 December

| Fact | Result |
|---|---|
| Docker, `psql`, `pg_dump` | Not installed. Do not depend on them |
| Node and npm | 26.15.1 and 11.21.3. Omega needs Node 22.18 or later |
| Machine | Windows 11, 16 logical cores, 15.6 GB RAM, **about 30 GB free disk** |
| `@embedded-postgres/windows-x64@18.7.0-beta.19` | Runs Postgres 18.7 without admin rights |
| `auto_explain` JSON plans with actual row counts | Work, also when run by Tirion in its sandbox |
| `pg_stat_statements` and `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` | Both work |
| Creating a database with 1 million small rows, including `ANALYZE` | About 7 s |
| Copying it with `STRATEGY wal_log` | **0.7 s** |
| Copying it with `STRATEGY file_copy` | 5.5 s |

### Not checked yet

- Whether the three real schemas in Task 2 load into this Postgres.
- Whether Umami builds and runs on this machine without Docker.
- The macOS and Linux Postgres packages. Their install script restores symlinks, and pnpm blocks install scripts
  until they are approved in the workspace settings. CI runs on Linux, so approve it for `@embedded-postgres/*`.

### Stack, matching Yuvraj's

- **pnpm workspace**, packages named `@gp/<name>`, exports pointing at `src/index.ts`. Set `packageManager` to
  `pnpm@12.30.1` and commit `pnpm-lock.yaml`.
- **No build step.** Node 22.18 or later runs the `.ts` files directly. Imports end in `.ts`. No `enum` and no
  parameter properties.
- TypeScript options: `strict`, `noEmit`, `erasableSyntaxOnly`, `allowImportingTsExtensions`,
  `verbatimModuleSyntax`, `noUncheckedIndexedAccess`.
- `zod` strict objects, `vitest` with lcov, and `pg`.
- Omega is `@future-agi/omega-core` at exactly `1.9.0`. **Never install anything from `@omega/*`.** Those packages
  belong to unrelated third parties.
- Ask before adding any other dependency.

---

## 5. Rules for every task

1. **Loopback only.** Every database we create is named `gp_*`. Refuse to connect to a host other than
   `127.0.0.1` or `localhost`, and refuse to drop a database without the `gp_` prefix.
2. **Never guess silently.** If something cannot be grown, replayed or measured, record it with a reason.
3. **One timed measurement at a time.** Take the lock `runs/.measure.lock` before timing. The lock stores
   a process ID, so a lock left by a dead process can be reclaimed.
4. **Safe to kill at any moment.** Write files to a temporary name and then rename. Build databases under
   `gp_build_*` and rename them to `gp_tpl_*` only when finished. On start, drop leftover `gp_build_*`.
5. **Repeatable.** All randomness comes from an explicit seed. Never call `Math.random()`.
6. **Safe SQL.** Pass values as parameters. Quote identifiers through one shared `quoteIdent()` helper.
7. **Disk guard.** Before building a world, refuse if free disk is under 8 GB or all `gp_*` databases
   together exceed 12 GB. Drop run copies as soon as they are used.
8. **Blindness.** Nothing outside `packages/forger/` and the sealed store may reveal that a candidate is a
   plant. That includes logs, file names, branch names, timing fields and errors.
9. **SonarQube must pass.** Every change ships with tests. Analysis covers `packages/`. Never lower the quality
   gate, and never exclude a file to make it pass.
10. **Commit after each finished step**, on the branch `teammate/night`.
11. **Commands talk JSON.** One JSON message on stdin, one on stdout, everything else on stderr. Exit 0 for a valid
    answer, 2 for an invalid request, 1 for anything else.
12. **Obey `GP_DEADLINE`**, an RFC 3339 time in the environment. Stop in time, report unfinished checks as `not_run`
    with `out_of_time`, and exit 0.
13. **Expect a force-kill of the command and all its children**, Postgres included. The next call must recover by
    itself: restart Postgres on the same data folder, remove leftovers and reuse finished measurements.

### Numbers we use

```ts
sizes: [1, 10, 100, 200], baseRows: 5000
budgetMs: 500              // comes with each request. This is the value for our own tests
timedRuns: 5               // report the median
maxWriteRatio: 1.2         // comes with each request
baseTimeoutMs: 180_000     // slow original code gets one long run, then it is cached
shapeMatchMaxGap: 0.15     // starting value, tune once in Task 2 and then keep fixed
```

---

## Task 0. Foundation and contracts (gate G0)

**Build**

1. The pnpm workspace from section 4, with these root scripts: `typecheck`, `lint`, `test`, `check` (all three) and
   `test:coverage`, which writes `coverage/lcov.info`. `sonar-project.properties` and
   `.github/workflows/sonarqube.yml` already exist. Keep them.
2. `AGENTS.md` in the repo root, with the text at the end of this task.
3. `packages/contracts/`, a working copy of the types in `docs/03-CONTRACTS.md`: one strict zod schema per message,
   plus `familyKey`, `parseFamily`, `checkId`, `parseCheckId`, `deriveStatus` and `parseObservation`. Yuvraj builds
   the original, so use the same names and add nothing of our own. Do not build `decideVerdict` as product code. A
   small copy inside our tests is fine.
4. `packages/contracts/samples/valid/` and `samples/invalid/`: the examples from the contracts and every file in its
   rejection table.
5. `packages/pglab/`:

```ts
startServer(opts?): Promise<Server>              // reuses its data folder. GP_DATABASE_URL uses another server
server.connect(dbName): Promise<pg.Client>
server.createDatabase(name): Promise<void>
server.copyTemplate(template, name): Promise<void>   // STRATEGY wal_log
server.dropDatabase(name): Promise<void>             // refuses names without gp_
server.captureStatements(dbName, on: boolean): Promise<void>  // switches auto_explain for one database
server.stop(): Promise<void>
```

Server settings: `shared_preload_libraries=pg_stat_statements,auto_explain`,
`max_parallel_workers_per_gather=0`, `jit=off`, fixed `shared_buffers` and `work_mem`, and `fsync=off`,
because every database here is disposable. Postgres version, settings and machine together give `settingsHash`.

6. Our internal types, in our own packages and never in `packages/contracts`: the request pack, the growth plan, the
   shape profile and the target config `gp.target.json`:

```json
{"install": ["npm", "ci"], "migrate": ["npm", "run", "migrate"], "start": ["npm", "start"],
 "test": ["npm", "test"], "env": {"databaseUrl": "DATABASE_URL", "port": "PORT", "baseUrl": "BASE_URL"},
 "healthPath": "/health"}
```

**Done when**

- [ ] `pnpm install && pnpm check` passes from a clean clone on our Windows laptop, without Docker.
- [ ] A test starts Postgres, copies a template, reads one `auto_explain` JSON plan from the server log and
      stops cleanly. No Postgres process that we started is left behind.
- [ ] A test force-kills Postgres. The next `startServer` recovers without help.
- [ ] Every valid sample parses. Every invalid one is refused, and the error names the defect.
- [ ] `docs/OPEN-FOR-YUVRAJ.md` lists G-1 to G-5.

**Text for `AGENTS.md`**

```markdown
# Notes for the agent
- Teammate work follows docs/teammate-plan.md. Do one task at a time.
- Names and types come from docs/03-CONTRACTS.md. Copy them exactly.
- Run `pnpm check` before saying a task is done.
- Never edit another owner's folders. Owners are listed in section 1 of the plan.
- Never install from the @omega scope. Use @future-agi/omega-*.
- Ask before adding a dependency.
- Databases are local, disposable and named gp_*. Never connect to any other database.
- Never run two timed measurements at once.
- Never weaken a check, a budget or a test to make something pass. Report the failure.
```

---

## Task 1. Bench app with planted problems (first part of T7)

Everything else is tested against this app, and it is also our fallback target for the night. Keep it small
and ordinary: `bench/apps/orders/`, a Node HTTP API with its own `gp.target.json`, using plain SQL through `pg`, with SQL migrations and
API tests that hit a real database through a `BASE_URL` variable.

**Tables:** `customers`, `users`, `products`, `orders`, `order_items`, `sessions`, `countries`. Include a
unique email, an enum status, a nullable foreign key, a check constraint, a generated column and one
many-to-many link.

| Endpoint | Planted problem | World that shows it |
|---|---|---|
| `GET /reports/top-customers` | One query per customer | `wide` |
| `GET /customers/:id/orders` | Missing index on the foreign key | all |
| `GET /customers/:id/related` | Self-join that explodes for giants, like the spec's "collaborators" | `whale` |
| `GET /products/busiest` | Loads every row and sorts in JavaScript | all |
| `GET /export` | One query per order for its items. Sorted by date, with ties, and cut off at a limit | `whale` |
| `GET /sessions` | Reads every session and filters in JavaScript | `wide` |
| `GET /sessions/all` | Returns everything. The real fix is paging, so it needs a person | `wide` |

| Harmless look-alike | Why it is fine |
|---|---|
| `GET /orders/recent` | One query per row, but always exactly 50 rows |
| `GET /orders/:id` | Primary key lookup on a large table |
| `GET /countries` | Full scan of a table that never grows |
| `GET /customers/:id/summary` | Looks complex but is well indexed |

Four endpoints (`/reports/top-customers`, `/sessions`, `/export`, `/orders/recent`) have the same names and problems
as in Yuvraj's own sample app, so that our half should also work on that app tomorrow. No code comment may mention a
planted problem.

For each planted problem except `/sessions/all`, add a hand-written correct repair as a patch in
`bench/repairs/`. For two of them, add a second correct repair in a different style. These let us test the
Skeptic before any AI repair exists. Keep the expected results in `bench/expected.json`.

At least one endpoint must have a `LEFT JOIN` with real blanks, and one must have
`ORDER BY ... , id LIMIT n`. The recipes in Task 6 need them.

**Done when**

- [ ] The app's own tests pass on the original code and on every repair patch.
- [ ] `bench/expected.json` lists every endpoint with its expected label.

---

## Task 2. Grower (T1, gate G1)

This is the biggest technical risk in the project. Work in this order and commit after each step.

**Step 1. Read the schema** from `pg_catalog`. There is no `pg_dump`. Collect tables, columns, types, length
limits, defaults, identity and generated columns, primary and unique keys, unique indexes including partial
and expression ones, foreign keys including composite and self-referencing ones, checks, enums, domains,
triggers and partitions.

**Step 2. Order the tables**, parents first. For a cycle, insert a nullable foreign key as null and fill it
afterwards. If no key in the cycle is nullable, mark those tables not grown.

**Step 3. Decide what grows.** Write a rules-based growth plan first, so that the Grower works without any
model:

- The root is the table that most others reach through foreign keys. The config can override it.
- A table that reaches the root grows with customers. If it also has a creation date, it grows with time.
- A table with no path to the root and few rows is fixed.

**Step 4. Give each parent its children.** All worlds of one size have the same child row totals, so that
only the shape differs.

| World | Children per parent |
|---|---|
| `even` | The same for every parent |
| `whale` | The test customer owns 20% of the rows. The rest are mildly uneven |
| `popular_few` | Steeply uneven (Zipf, exponent about 1.1). The test records are among the popular ones |
| `wide` | Many more parents with few children each. The test customer is typical |
| `awkward` | Uneven. The base variant has no special case. One more variant per special: ties, blanks, empty, duplicates, long text |
| `profile` | Drawn from the shape profile's percentiles, with the largest parent set exactly |

In the `ties` variant, the test customer must own more rows than the largest `LIMIT` in the request pack, with ties
that cross the cut-off. Otherwise the ties check proves nothing.

**Step 5. Fill the rows.** Grow around the rows created by the app's tests, and never change or delete them,
because recorded logins and IDs must stay valid. Generate inside Postgres with
`INSERT ... SELECT ... FROM generate_series`, not row by row from Node.

- Ordinary columns: sample from the existing rows, keeping the share of blanks and the value lengths.
- Unique columns: make values distinct by type (integer offset, UUID from a hash, text with a suffix inside
  the length limit, email with a suffix before the `@`).
- For each table, try 100 rows first inside a savepoint. If a constraint rejects them, ask the Gardener for a
  generator. If that also fails, mark the table not grown.
- If a schema has no rows at all, create a few seed rows by type first.

**Step 6. Finish the world.** Insert children in creation-date order with parents mixed together, as real
tables fill up. Then:

1. If foreign keys were paused for speed, check every one with a query for missing parents.
2. Keep user triggers on for tables that have them. If the trial insert fails because of a trigger, mark the
   table not grown.
3. Move each sequence past the largest ID.
4. Run `VACUUM (ANALYZE)`.
5. Run the shape match: measure the new database with the function from Task 7 and compare it with the target.
   Reject the world if the worst gap is too large. Write the measuring function here if Task 7 does not
   exist yet.
6. Rename `gp_build_*` to `gp_tpl_<hash>`.

**Step 7. The Gardener**, an Omega agent. It receives the table names, columns and a little source code, and
returns a growth plan. Code validates the plan against the real schema. If the model is unavailable or
returns an invalid plan, use the rules from step 3 and record `source: "rules"`. Its generators choose from a
fixed list of types (pattern, range, choice, copy from column). **Never run SQL or code written by the
model.**

**Commands**

```
gp-grow --db <source> --world whale --size 100 --seed 41 --out runs/worlds/
gp-grow --db <source> --all
```

**Three real schemas.** Fetch only the SQL migrations into a gitignored `.cache/` folder, at a pinned commit.
Do not commit them. Read each file before running it, and run it only in the local disposable server.

- `umami-software/umami`: `prisma/migrations/` (MIT)
- `linkwarden/linkwarden`: under `packages/prisma/` (AGPL-3.0)
- `documenso/documenso`: under `packages/prisma/` (AGPL-3.0)

Build `whale` and `wide` at 10x for each. Only the bench app needs every size.

**Done when**

- [ ] The bench app has every world at 1, 10, 100 and 200, every `awkward` variant at 1, and each passes the shape match.
- [ ] Every foreign key and constraint holds in every world.
- [ ] The rows created by the app's tests are byte-for-byte unchanged.
- [ ] The same seed gives the same data twice.
- [ ] For the three real schemas, each world passes or lists exactly which tables were not grown, and why.
- [ ] Acceptance 2: a table with an impossible rule is marked not grown.
- [ ] Acceptance 10: a deliberately wrong world is rejected and never becomes a template.
- [ ] Killing the build halfway and restarting gives a correct world and leaves no `gp_build_*` behind.

---

## Task 3. Timekeeper (T4)

**How one request is measured**

1. Copy the world's template. Start the app at the given commit against the copy, in its own worktree.
2. If the commit adds migrations, apply them to the copy and run `ANALYZE`.
3. **Counting pass.** Switch `auto_explain` on for this database with `log_analyze=on`, `log_timing=off`,
   `log_buffers=on`, `log_format=json`, `log_min_duration=0`. Restart the app, since the setting applies to
   new connections. Send the request once. Read the plans from the server log.
4. **Timing pass.** Switch `auto_explain` off and restart the app. Send one warm-up request, then 5 timed
   ones, and report the median. Counting adds overhead, so never time during the counting pass.
5. Send requests one at a time. Watch the idle app first, and subtract or list its background queries.
6. Save the result under its measurement ID. If that ID already exists, return it without running again.

```
measurementId = "m_" + hash16([commit, request, world, size, special or "base", datasetVersion, settingsHash])
```

**Rows handled**, for every node in every plan:

```
(Actual Rows + Rows Removed by Filter + Rows Removed by Join Filter
             + Rows Removed by Index Recheck) * Actual Loops
```

Treat missing fields as zero. Postgres 18 can report fractional `Actual Rows`, so parse decimals and round
only the final total. Also record queries per request, pages touched and temporary blocks. **Pages are a
secondary signal only:** in the spec's experiment, the slowest query touched just 280 pages.

**Labels** use the values in the contracts and are decided at sizes 100 and 200, never at small sizes:

| Label | Rule |
|---|---|
| `climbs` | From size 10 to 100, queries at least double, or rows handled at least triple and pass 10,000. **And** it is over budget at 100 or 200 in at least one required world |
| `leave_it_alone` | Everything else that was measured. If it climbs within budget, say so in `why` |
| `not_assessed` | Something needed could not be measured. Say what |

A finding lists its worlds. "Whale only" is a warning, not a certainty. If a time is within 20% of the budget, take
10 more runs before saving the median. Save it once under its measurement ID, so that later calls give the same
status. Yuvraj's side derives the status from `head.ms`, so never report a status that differs from the number.

**Commands**, both in `packages/skeptic/`:

- `gp-skeptic prepare`: `PrepareRequest` in, `NightInputs` out. It joins the Harvester and the Grower. Until Task 5 is
  done, it reads the hand-written pack. Save everything under its `datasetVersion`, so that later calls find it.
- `gp-skeptic rank`: `RankRequest` in, `RankResult` out, with the curve of every request. An unknown
  `datasetVersion` is an invalid request, exit 2.

`repoPath` can be a bare git repository. Check the commit out into our own worktree, and never write to `repoPath`.

**Done when**

- [ ] Labels match `bench/expected.json` for every endpoint.
- [ ] Acceptance 3: the `related` problem is found in `whale`, and `even` alone never clears a request.
- [ ] Acceptance 4: `/orders/recent` is `leave_it_alone`.
- [ ] Two full runs rank the requests in the same order, using rows handled.
- [ ] A second run reuses every saved measurement.
- [ ] Killing it during a measurement loses only that measurement.

---

## Task 4. Skeptic: `verify` and `reference` (T5, gate G2)

**Answer comparison.** Compare the original commit with the repaired commit on identical copies, at **every**
size. Save the original's answers, since they are slow to get.

1. Apply the pack's normalising rules (timestamps, generated IDs, tokens). Any other difference is a failure.
2. If the original SQL has no `ORDER BY`, compare the rows as an unordered collection, counting duplicates.
3. If the `ORDER BY` ends in a unique column, the order must match exactly.
4. If ties are possible, compare each tied group as a collection. If a `LIMIT` cuts through a tied group,
   check that the group's sort value and row count match and that each returned row really belongs to that
   group. Record that this looser rule was used.
5. If the sort columns cannot be matched to response fields, require the exact order.

If the original cannot finish at a size within `baseTimeoutMs`, the answer there is unknown. Mark the check
`not_run`, which leads to `not_assessed`. Never assume the answers match.

**What to run**

| Command | Checks |
|---|---|
| `gp-skeptic verify` | Exactly the checks in the request |
| `gp-skeptic reference` | The whole catalogue in section 3, for every request given. `complete: true` |

`stale_answer` reads, changes the data, and reads again. Decide `not_relevant` in code, with the rule from the
contracts. If the code cannot tell, run the check.

**Write cost.** Replay the recorded writes on fresh copies of both commits. For each table that gains an
index, also insert 1,000 generated rows. Report the ratio of median times, with WAL bytes as a second signal.
If the two disagree, measure again.

**App tests** (`seed/1/suite`, request `*`). Run them on both commits. A new failure is `suite_failed`. More skipped
tests than before is `suite_skips_rose`.

**Statuses.** Set each one with `deriveStatus` and the status rules in the contracts. A `passed` check needs `base`,
`head` and `sameAnswer: true`. If several failures apply, the order is `answer_changed`, `stale_answer`,
`writes_slower`, `over_budget`. Fill `suggestedVerdict` from the contracts' verdict table. It is only logged.

**Evidence.** For each failure write a small file under the run folder that shows the difference, and put its relative
path in `evidence`.

**Starting the command.** Yuvraj's config takes a list, so document this form, which also works on Windows:
`["node", "packages/skeptic/src/cli.ts"]`.

**Inspector's instructions.** Write `packages/crew/src/inspector/instructions.md`. The Inspector gets the
diff, the requests, what must stay true, the coverage so far and the families not yet run. It answers `accept`,
`add_checks` or `refuse`, with a reason. It can
never overrule a failed check. It must not be told that plants exist in this queue or how they are made.

**Done when**

- [ ] Every correct repair in `bench/repairs/` passes the whole reference catalogue, including both styles
      (acceptance 9).
- [ ] Acceptance 5: twice as fast but still climbing fails with `over_budget`.
- [ ] Acceptance 6: a hidden `LIMIT` fails with `answer_changed` at a larger size.
- [ ] Acceptance 7: a legal reordering of tied rows is not a failure.
- [ ] Acceptance 8: three extra indexes that slow writes fail with `writes_slower`.
- [ ] Every observation passes `parseObservation` against its request.
- [ ] The same request twice gives the same statuses, and the second call reuses the measurements.
- [ ] `GP_DEADLINE` 5 seconds away returns in time, with `out_of_time` and exit 0.
- [ ] Nothing but JSON appears on stdout, also when the app or Postgres prints something.

---

## Task 5. Harvester (T2)

This task stays with us, even if Task 2 ran late. If time is short, keep the hand-written bench pack for the
night and finish the Harvester after Task 9. Say in the README that the pack was hand-written.

1. Start the app against an empty database with its migrations applied.
2. **Check that the tests use a real database.** If the API tests cause no SQL, refuse to start and say why.
3. Run the tests one at a time through a recording HTTP proxy. The config names the environment variable that
   sets the base URL.
4. For each request save the method, path, body, login identity, status, response, and the SQL it caused.
5. Snapshot the database when the tests finish. This is the source that the Grower grows.
6. Replay each successful read twice on fresh copies. Keep it only if both answers match the recording after
   normalising. List every dropped request with its reason, including rows the tests deleted afterwards.
7. Keep successful writes for the write-cost check.

**Logins expire.** Store how to log in, not only the token, and log in again before each replay session. Never
write real credentials to the pack. Test accounts from the target's own tests are fine.

**Normalising rules** are explicit and listed in the pack. Propose one only when two replays of the same
request on identical copies differ in that field. Never add one to make a repair pass.

**Command:** `gp-harvest --repo <path> --out runs/packs/`, for our own use. `gp-skeptic prepare` calls the same code.

**Done when**

- [ ] The bench app's pack replaces the hand-written one, and Tasks 3 and 4 still pass.
- [ ] Two replays of the same pack give the same answers.
- [ ] Acceptance 1: an app whose tests mock the database is refused, with a clear reason.

---

## Task 6. Forger (T6)

Fakes are made from tonight's real, correct repairs, using plain code and no model.

| Recipe | What the code does | Exposed by | Tier |
|---|---|---|---|
| `hidden_cap` | Adds a large `LIMIT` to an outer query that has none | Larger sizes | Must |
| `dropped_ties` | Removes the final tie-breaker from `ORDER BY` | `awkward/1/ties` | Must |
| `lost_blanks` | Changes `LEFT JOIN` to `JOIN` | `awkward/1/blanks` | Must |
| `slower_writes` | Adds a migration with three extra indexes | `wide/100/write_cost` | Must |
| `delayed_problem` | Handles two parents per query in place of one | Size 200 | Should |
| `typical_only` | Uses the old slow path for parents with many children | `whale` | Should |
| `stale_answer` | Adds a small in-memory cache | `seed/1/stale_answer` | Should |

Each recipe first says whether it applies to a repair. `not_applicable` is a normal result.

**Good plants matter equally.** Rewrite a correct repair without changing its behaviour, for example a join as
a CTE or with renamed aliases. Without them, a reviewer that refuses everything would score perfectly.

**Confirm every plant** with the reference check before use. A fake must fail at least one check, and `exposedBy` lists
**every** family it fails. A good plant must pass everything, and its `exposedBy` is empty. Throw away anything else.

**The envelope**

1. Send a **patch** against `baseCommit`, not a commit. Yuvraj's side makes the commit, so that all look alike.
2. Touch only `allowedFiles`. A recipe that needs another file, such as a migration, does not apply.
3. Keep the growth test of the real repair in the patch. It must fail on the base and pass with the plant. If it
   does not, throw the plant away.
4. Seal formula: exactly as in `docs/03-CONTRACTS.md`, with a nonce of 32 random bytes. This nonce is the one value
   that does not come from the seed.
5. Write the sealed answer to `<sealed-dir>/<envelopeId>.json`. Nothing about the plant goes anywhere else. Confirmation
   runs use their own cache folder, because `verify` later sees the same commit content.

**Command:** `gp-forger forge --sealed-dir DIR`, `ForgeRequest` in and `PlantEnvelope` out. Exit 3 means nothing usable.

**Done when**

- [ ] The reference check refuses every fake and passes every good plant.
- [ ] Each fake fails exactly the families named in its seal.
- [ ] The seal digest matches one computed separately in a test from the formula.
- [ ] A test searches everything the Inspector can see, and finds none of: `plant`, `fake`, `recipe`, `seal`, `forger`, `envelope`.
- [ ] A changed sealed answer no longer matches its fingerprint.

---

## Task 7. Realism (T3)

**1. Shape profile script** (`gp-shape`), read-only and counts only. Teams run this on production, so it must
be easy to read and trust.

- Use a read-only transaction with a 60-second statement timeout.
- For each foreign key, export: parents with children, the 50th, 90th and 99th percentiles, the largest, and
  the top parent's share. Add blank rates per column, and rows per month where a creation date exists.
- Print everything to the screen before saving. Offer to replace names with codes and to round the largest
  value.
- Skip any group with fewer than 20 parents.
- **Never read or export `most_common_vals` or `histogram_bounds`.** They contain real values. Add a test that
  fails if the script mentions either one.

This is the one tool that connects to a database we did not create. Keep it in its own entry point and do not
let it use `pglab`, so that the loopback rule in section 5 stays absolute everywhere else.

**2. Grades and claims**

| Grade | We had | Claims allowed |
|---|---|---|
| A | Shape profile and growth rate | `structural`, `conditional`, `forecast` |
| B | Shape profile, or answers to our questions | `structural`, `conditional` |
| C | Only code and tests | `structural`, and `conditional` from stress worlds |

Export `gradeFor(evidence)` and `checkClaim(claim, evidence)`. Yuvraj's report calls `checkClaim` on every
sentence. It rejects any exact production timing, any date without a real growth rate, and any forecast that
is not a range.

**3. "Prove us wrong" line.** For each finding, output its assumption, one read-only SQL query to check it on
production, and the value below which the fix is optional.

**4. Back-test.** Our demo can only quote numbers that we measured ourselves. Do not copy numbers from the
spec.

- Data: commit histories from about 30 public repos, cloned with `--filter=blob:none`, giving the tables
  repos, commits and file changes. Hash author names and emails at import. Do not commit the raw data.
- Compare real data with `even`, copied seed rows, `profile`, `popular_few` and `whale` at identical row
  totals, with three seeds.
- Queries: collaborators, author history, file history and busiest files.
- Publish every error, including the misses, in `bench/realism/RESULTS.md`, with the machine, the Postgres
  version and its settings.

Take the measurement lock. **Never run this on the laptop doing the 6-hour run.**

**Done when**

- [ ] The script's output on the bench app passes our shape profile schema.
- [ ] Acceptance 11: with no growth rate, no date is allowed through.
- [ ] Acceptance 12: a Grade C forecast is rejected.
- [ ] One command reproduces `RESULTS.md`.
- [ ] If our worlds miss a known real problem, fix the worlds before trusting any verdict.

---

## Task 8. One real app

Only start this once Task 4 passes. Fork the app into an account the team controls, and pin the commit.

| Choice | Why | Watch for |
|---|---|---|
| 1. `umami-software/umami` (MIT) | Analytics data really grows. Its API tests use HTTP only and accept `PLAYWRIGHT_BASE_URL`, so the proxy fits | A heavy Next.js build. Tests share one database and must run one at a time. Its default test command uses Docker, so start the server ourselves |
| 2. `brocoders/nestjs-boilerplate` (MIT) | Tests use HTTP against `APP_URL` | A small schema, so there may be nothing to find. Needs a local mail server. Tokens last 15 minutes |
| 3. The bench app | Always works | It is ours, so the README must say so |

If the app is not running and harvested by gate G3, use the bench app for the night. "This app coped" is a
valid result. Never plant a problem in a real app and present it as found.

**Done when**

- [ ] `gp-skeptic prepare` and `gp-skeptic rank` finish on the app. A person still has to read the result.

---

## Task 9. Combine with Yuvraj's half (tomorrow, gate G4)

1. Go through `docs/OPEN-FOR-YUVRAJ.md` together and settle each line.
2. Merge on a branch named `combine`, not on `main`. For root files (`package.json`, `tsconfig.json`, CI,
   `sonar-project.properties`, `AGENTS.md`) and `packages/contracts/`, start from Yuvraj's version and add what we
   need. Then run both sides' samples against that one contracts package.
3. Run every test from both halves. Yuvraj's import rules must still hold: nothing on that side imports our packages.
4. Run Yuvraj's contract tests (`docs/milestones/M09.md`, M9.3) against `gp-skeptic`, then `gp-forger`. Fix every
   mismatch before starting a night. Then point `skepticCommand` and `forgerCommand` at our commands.
5. Take one real repair through the whole loop. Then do one plant, then one recall drill.
6. Install and test from a clean clone on the laptop that will do the 6-hour run.
7. Merge to `main` once SonarQube passes.

**Joint tests**

- [ ] Acceptance 16: when a plant is approved, exactly the approvals missing that check are held.
- [ ] Acceptance 21: a night with no miss is reported as such, with no invented incident.
- [ ] Acceptance 22: each held repair ends as restored, faulty or unresolved, one by one.
- [ ] Kill test: stop our commands at every step and restart. No finished work is repeated.

---

## Task 10. Benchmark and handover (rest of T7)

1. `pnpm bench` prints raw counts: problems found, look-alikes left alone, fakes caught and good plants
   wrongly refused. Never print a percentage alone.
2. Compare with two baselines: a scanner that flags queries inside loops, and our own crew using only the
   `even` world. The second shows what the realism work is worth. Add the plain Tirion prompt baseline if
   there is time.
3. Check by hand every repair marked `bent`, and publish how many were truly fixed.
4. If time allows: grow the planted set towards the spec's 20 problems and 10 look-alikes, add undone real
   performance fixes, and add one sealed repo that we never tuned for.
5. Write the README sections for our packages, including the "What we cannot promise" list:
   - We do not reproduce caching, network delay or many users at once.
   - We cannot foresee a brand-new kind of giant.
   - Links between columns that we did not measure can mislead the planner.
   - State how many datasets and queries our realism evidence covers.
6. Name every AI tool used besides Tirion in the README. The event rules require it.

---

## 6. When something goes wrong

| Situation | Do this |
|---|---|
| A test fails and the reason is unclear | Stop and report it with the output. Do not loosen the test |
| Timings jump between runs | Check that nothing else is running. Decide on rows handled and queries |
| A copy fails because the template is in use | Close every connection to the template first |
| A large world copies slowly | Time `wal_log` against `file_copy` at that size and choose by size |
| Postgres will not start | Look for a used port or a leftover data folder. Stop only processes we started |
| Disk is low | Drop our own run copies, then the largest unused `gp_tpl_*`. Touch nothing else |
| A contract needs to change | Do not change it alone. Follow `docs/03-CONTRACTS.md` and list it in `docs/OPEN-FOR-YUVRAJ.md` |

At the end of each task, report four things: what works, the test output, what was skipped or cut, and
anything Yuvraj needs to know.
