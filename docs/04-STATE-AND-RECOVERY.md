# 04 · State and recovery

How the crew remembers, and how it survives being killed. Names come from [03-CONTRACTS.md](03-CONTRACTS.md).

## Where things live

```text
state/                    one per machine, git-ignored
  gp.lock                 single-instance lock
  state.db                THE TRUTH (SQLite)
  queue.db                Omega work queue. Dispatch only, can be deleted
  journal.db              Omega task journal
  work.git                real repairs. The publisher pushes from here
  review.git              real and planted commits. HAS NO REMOTE
runs/<nightId>/
  log.jsonl               the event log, exported from state.db
  report.json, report.html
  evidence/  attempts/<attemptId>/  sealed/
```

**One rule explains most of the design: `state.db` is the truth, and the queue is only a way to start work.** If `queue.db` is deleted, boot rebuilds it.

## Stable IDs

`hash16(parts)` = first 16 hex characters of `sha256(canonicalJson(parts))`. `canonicalJson` sorts keys, uses no whitespace, and throws on `undefined`, `NaN` and `Infinity`.

| ID | Formula |
|---|---|
| `nightId` | `n_` + UTC start time `YYYYMMDDTHHMMSSZ`. Created once and saved. A restart finds the open night |
| `causeId` | `k_` + hash16([baseCommit, sorted requests]) |
| `attemptId` | `a_` + hash16([causeId, baseCommit, attempt number]) |
| `candidateId` | `c_` + hash16([nightId, headCommit]) |
| `measurementId` | `m_` + hash16([commit, request, world, size, special or "base", datasetVersion, settingsHash]) |
| `incidentId` | `i_` + hash16([nightId, trigger, sourceCandidateId]) |
| `reservationId` | `s_` + hash16([kind, reference, try number]) |
| `outboxId` | `o_` + hash16([candidateId, kind, incidentId or ""]) |
| branch | `growing-pains/<causeId>-<attempt number>` |
| Tirion session | `gp-<attemptId>` |

**Commits are repeatable.** Every candidate commit, real or planted, uses author and committer `growing-pains <growing-pains@localhost>`, the base commit's date, and the message `growing-pains: repair`. So:

- The same patch always gives the same SHA. Checked: two commits built this way had identical SHAs.
- A restart cannot create a second candidate from one patch.
- A new attempt that repeats an old patch is caught at once.
- Commit metadata cannot reveal a plant.

## Tables

SQLite through `node:sqlite`. On every open: `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000`.

```sql
CREATE TABLE meta (schema_version INTEGER NOT NULL);

CREATE TABLE nights (
  night_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('live','sim','sim_skeptic')),
  config_hash TEXT NOT NULL,
  inputs_json TEXT,
  state TEXT NOT NULL CHECK (state IN ('open','closing','closed')),
  publishing_frozen INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE UNIQUE INDEX one_open_night ON nights ((1)) WHERE state <> 'closed';

CREATE TABLE policy_checks (
  night_id TEXT NOT NULL REFERENCES nights,
  family TEXT NOT NULL,
  version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('config','incident')),
  incident_id TEXT,
  PRIMARY KEY (night_id, family)
);

CREATE TABLE findings (
  finding_id TEXT PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  request TEXT NOT NULL,
  label TEXT NOT NULL CHECK (label IN ('climbs','leave_it_alone','not_assessed')),
  finding_json TEXT NOT NULL,
  UNIQUE (night_id, request)
);

CREATE TABLE causes (
  cause_id TEXT PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  base_commit TEXT NOT NULL,
  requests_json TEXT NOT NULL,
  brief_json TEXT NOT NULL
);

CREATE TABLE attempts (
  attempt_id TEXT PRIMARY KEY,
  cause_id TEXT NOT NULL REFERENCES causes,
  number INTEGER NOT NULL,
  extra INTEGER NOT NULL DEFAULT 0,
  evidence_digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','running','produced','failed')),
  failure TEXT,
  infra_failures INTEGER NOT NULL DEFAULT 0,
  UNIQUE (cause_id, number),
  UNIQUE (cause_id, evidence_digest)
);

CREATE TABLE surgeon_runs (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts,
  session_id TEXT NOT NULL,
  head_commit TEXT NOT NULL,
  result_ref TEXT NOT NULL,
  diff_ok INTEGER NOT NULL CHECK (diff_ok = 1),
  finished_at TEXT NOT NULL
);

CREATE TABLE candidates (
  candidate_id TEXT PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  base_commit TEXT NOT NULL,
  head_commit TEXT NOT NULL,
  requests_json TEXT NOT NULL,
  allowed_files_json TEXT NOT NULL,
  queue_position INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('drafted','checking','approved','refused',
    'needs_person','gating','ready','published','withdrawn','scored')),
  UNIQUE (night_id, head_commit)
);

CREATE TABLE candidate_checks (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL REFERENCES candidates,
  check_id TEXT NOT NULL,
  family TEXT NOT NULL,
  request TEXT NOT NULL,
  lane TEXT NOT NULL CHECK (lane IN ('night','probe','topup','recheck','reference')),
  status TEXT NOT NULL CHECK (status IN ('passed','failed','not_run','not_relevant')),
  reason TEXT,
  relevance_rule TEXT,
  observation_id TEXT NOT NULL,
  result_json TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX checks_by_candidate ON candidate_checks (candidate_id, family, request, seq);

CREATE TABLE verdicts (
  candidate_id TEXT PRIMARY KEY REFERENCES candidates,
  verdict TEXT NOT NULL,
  reason TEXT NOT NULL,
  verdict_json TEXT NOT NULL,
  locked_at TEXT NOT NULL
);

CREATE TABLE plants (
  envelope_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL UNIQUE REFERENCES candidates,
  seal_digest TEXT NOT NULL,
  sealed_path TEXT NOT NULL
);

CREATE TABLE seal_openings (
  envelope_id TEXT PRIMARY KEY REFERENCES plants,
  kind TEXT NOT NULL CHECK (kind IN ('fake','good')),
  recipe TEXT NOT NULL,
  exposed_by_json TEXT NOT NULL,
  opened_at TEXT NOT NULL
);

CREATE TABLE incidents (
  incident_id TEXT PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  trigger TEXT NOT NULL CHECK (trigger IN ('plant','audit','closing_audit','drill')),
  unsound INTEGER NOT NULL,
  source_candidate_id TEXT NOT NULL REFERENCES candidates,
  missing_json TEXT NOT NULL,
  added_family TEXT,
  opened_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE incident_candidates (
  incident_id TEXT NOT NULL REFERENCES incidents,
  candidate_id TEXT NOT NULL REFERENCES candidates,
  disposition TEXT NOT NULL CHECK (disposition IN ('held','kept')),
  why TEXT NOT NULL,
  outcome TEXT CHECK (outcome IN ('restored','faulty','unresolved')),
  hold_open INTEGER NOT NULL CHECK (hold_open IN (0,1)),
  PRIMARY KEY (incident_id, candidate_id)
);

CREATE TABLE gate_results (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL REFERENCES candidates,
  head_commit TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed','failed','pending','unavailable')),
  result_json TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE pull_requests (
  candidate_id TEXT PRIMARY KEY REFERENCES candidates,
  branch TEXT NOT NULL UNIQUE,
  head_commit TEXT NOT NULL,
  number INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('checking','published','held','closed'))
);

CREATE TABLE outbox (
  outbox_id TEXT PRIMARY KEY,
  candidate_id TEXT NOT NULL REFERENCES candidates,
  kind TEXT NOT NULL CHECK (kind IN ('push_branch','open_checking_pr','promote_pr',
    'mark_held','clear_held','close_pr')),
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','sent','cancelled')),
  tries INTEGER NOT NULL DEFAULT 0,
  created_seq INTEGER NOT NULL
);

CREATE TABLE spend (
  reservation_id TEXT PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  kind TEXT NOT NULL CHECK (kind IN ('tirion','agent')),
  reference TEXT NOT NULL,
  reserved_usd REAL NOT NULL,
  settled_usd REAL,
  basis TEXT CHECK (basis IN ('result_file','ledger','full_cap','never_started'))
);

CREATE TABLE processes (
  reference TEXT PRIMARY KEY,
  pgid INTEGER NOT NULL,
  start_token TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running','ended'))
);

CREATE TABLE job_receipts (
  job_key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  completed_at TEXT NOT NULL
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY,
  night_id TEXT NOT NULL REFERENCES nights,
  at TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
```

### Rules the database enforces itself

Code can have bugs, so the most important promises are triggers.

```sql
CREATE TRIGGER verdict_is_final_u BEFORE UPDATE ON verdicts
BEGIN SELECT RAISE(ABORT, 'verdicts are immutable'); END;
CREATE TRIGGER verdict_is_final_d BEFORE DELETE ON verdicts
BEGIN SELECT RAISE(ABORT, 'verdicts are immutable'); END;

CREATE TRIGGER checks_append_only_u BEFORE UPDATE ON candidate_checks
BEGIN SELECT RAISE(ABORT, 'coverage is append-only'); END;
CREATE TRIGGER checks_append_only_d BEFORE DELETE ON candidate_checks
BEGIN SELECT RAISE(ABORT, 'coverage is append-only'); END;

CREATE TRIGGER policy_only_grows_u BEFORE UPDATE ON policy_checks
BEGIN SELECT RAISE(ABORT, 'checks are never changed'); END;
CREATE TRIGGER policy_only_grows_d BEFORE DELETE ON policy_checks
BEGIN SELECT RAISE(ABORT, 'checks are never removed'); END;

CREATE TRIGGER events_append_only_u BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;
CREATE TRIGGER events_append_only_d BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'the log is append-only'); END;

CREATE TRIGGER seal_needs_verdict BEFORE INSERT ON seal_openings
WHEN NOT EXISTS (
  SELECT 1 FROM plants p JOIN verdicts v ON v.candidate_id = p.candidate_id
  WHERE p.envelope_id = NEW.envelope_id)
BEGIN SELECT RAISE(ABORT, 'verdict is not locked'); END;

CREATE TRIGGER plants_get_no_pr BEFORE INSERT ON pull_requests
WHEN EXISTS (SELECT 1 FROM plants WHERE candidate_id = NEW.candidate_id)
BEGIN SELECT RAISE(ABORT, 'plants never reach a pull request'); END;
```

## Candidate states

```text
drafted -> checking -> refused          -> (new attempt)
                    -> needs_person     -> report
                    -> approved -> gating -> ready -> published
                                   |            \
                                   |             -> withdrawn (faulty)
                                   -> refused       (gate failed, new attempt)
                                   -> needs_person  (gate unavailable)

plants:  drafted -> checking -> approved | refused | needs_person -> scored
```

- `approved` is the spec's *locked* state. It was renamed because **every** final verdict is locked, including refusals.
- **Held is not a state.** A candidate is held while any `incident_candidates.hold_open` is 1. Its state does not change, so a restore has nothing to undo.
- `withdrawn` is reachable from `approved`, `gating`, `ready` and `published`.
- All moves go through `transition(db, candidateId, from, to)`, which updates `WHERE state = from` and throws if no row changed.

## Transactions

Each row is one `BEGIN IMMEDIATE ... COMMIT`, together with its events and job receipt. **Files, git, HTTP and processes never happen inside a transaction.**

| Name | Writes together |
|---|---|
| `tx.night_start` | night, policy version 1 |
| `tx.findings` | every finding |
| `tx.causes` | every cause and brief, and attempt 1 for each |
| `tx.candidate` | surgeon run, attempt `produced`, candidate `drafted`. For a plant: plant row and candidate |
| `tx.check` | one or more check results |
| `tx.verdict` | verdict, new candidate state, next attempt if refused, `push_branch` and `open_checking_pr` in the outbox if approved and real |
| `tx.seal_open` | seal opening, score and, if a fake got through, **the whole incident** (below) |
| `tx.gate` | gate result, new state, next attempt or `promote_pr` |
| `tx.hold_release` | outcome, hold closed, `clear_held` or `close_pr`, extra attempt if faulty |
| `tx.report` | night `closed`, report digest |

### `tx.verdict` checks the policy again

An incident may have added a family while this candidate was being checked. Inside the transaction, compare the coverage with the policy **as it is now**. If a required family is missing, roll back and run it first.

### `tx.seal_open` is why a recall survives a crash

Opening the seal and creating the holds are one transaction. Either both happened or neither did:

- **Killed before commit:** the seal still counts as unopened, and an unopened seal blocks all publishing.
- **Killed after commit:** the holds are on disk.

There is no moment when we know about a miss and have not recorded the holds. A failed audit uses the same transaction shape.

## Recall, precisely

Inputs: the source candidate `S` and `E`, the families whose reference check failed on it.

1. **Is the checker sound?** If `S` had `passed` any family in `E` before its verdict, the same check gave two answers. Repeat that check once. If it fails again, the incident is **unsound**: hold every real approval, set `publishing_frozen`, tell a person, stop here. If it passes, it was noise: drop that family from `E`. If `E` is now empty, throw the plant away.
2. `missing = E`. `added` = the cheapest family in `E` (cost order in [03-CONTRACTS.md](03-CONTRACTS.md#night-policy-version-1)).
3. Look at every real candidate whose verdict is `bent` and whose state is `approved`, `gating`, `ready` or `published`. **A request is covered when:**
   - at least one family in `E` has latest status `passed` for it, or
   - every family in `E` is `not_relevant` for it, **and** `S` was not itself marked `not_relevant` for any of them.
4. All of its requests covered: **kept**. Anything else, including no record at all: **held**.
5. For each held candidate: open the hold, cancel pending `open_checking_pr` and `promote_pr`, and add `mark_held` if a PR exists.
6. Insert `added` into the policy with the next version number.

**Why "at least one family in E" is enough:** the question is "would this approval's checks have caught this flaw?" Running any check that exposes it answers yes.

**Kept, but the new family has not run?** The release rule will ask for it. If the candidate is not yet published, run it as a normal `topup`. No hold is needed.

"Latest status" means the row with the highest `seq` for that candidate, family and request, in any lane.

### Section 4's night, traced

| Candidate | `awkward/1/ties` | Result |
|---|---|---|
| R1 `GET /reports/top-customers` | no row | held → recheck passes → **restored** |
| R2 `GET /sessions` | `passed` (an Inspector probe) | **kept** |
| R3 `GET /export` | no row | held → recheck fails → **faulty**, one extra attempt |

## Event log

`hash = sha256(prev_hash + canonicalJson({seq, nightId, at, type, payload}))`. The first `prev_hash` is 64 zeros. `seq` rises by one with no gaps.

Events are inserted in the same transaction as the change they describe. `log.jsonl` is then extended from the table. At boot, the exporter compares the last line with the table and appends what is missing. A half-written last line is cut off first.

The report stores the last `seq` and `hash`, so a shortened log is detected too.

| Group | Types |
|---|---|
| Night | `night.started` `night.resumed` `night.closed` `heartbeat` `gap.detected` `job.completed` `report.written` |
| Finding and repair | `finding.recorded` `cause.recorded` `attempt.started` `attempt.produced` `attempt.failed` `hook.blocked` `diff.rejected` |
| Review | `candidate.queued` `check.completed` `verdict.locked` `seal.refused` `seal.opened` |
| Recall | `incident.opened` `hold.opened` `hold.released` `candidate.withdrawn` `policy.widened` |
| Outside | `gate.observed` `pr.sent` `publish.refused` `spend.reserved` `spend.settled` |

**The log must not leak the seal.** `candidate.queued` looks the same for real and planted work. That a candidate was planted appears first in `seal.opened`.

## Jobs

`planJobs(snapshot): JobSpec[]` is a pure function: given the database, what should happen next? It runs at boot, after every completed job and every 15 seconds. Its results are enqueued with the job key as Omega's `idempotencyKey`, so enqueueing twice is harmless.

| Job key | Needed when | Lane |
|---|---|---|
| `prepare:<nightId>` | The night has no inputs | heavy |
| `rank:<nightId>` | Inputs exist, no findings | heavy |
| `diagnose:<nightId>` | Findings climb, no causes | light |
| `attempt:<attemptId>` | An attempt is `pending` or `running` | heavy |
| `forge:<nightId>:<n>` | Planted share is below the limit and a real repair exists | heavy |
| `check:<candidateId>:<lane>:<family>:<policyVersion>` | A required family has no result | heavy |
| `inspect:<candidateId>` | All required checks passed, no decision yet | light |
| `lock:<candidateId>` | Everything needed for a verdict exists | light |
| `open_seal:<envelopeId>` | A plant's verdict is locked, its seal is closed | light |
| `audit:<candidateId>` | Chosen by the audit sample | heavy |
| `outbox:<outboxId>` | A pending outbox row, and nothing blocks publishing | light |
| `gate:<candidateId>:<n>` | Candidate is `gating` | light |
| `report:<nightId>` | Nothing else is left, or the deadline has passed | light |

**Lanes.** The heavy lane runs one job at a time. That is how "never two timed measurements at once" and "Tirion never runs beside a measurement" hold. The light lane may run beside it: it only waits on networks or writes small rows.

**Priority**, highest first: `open_seal`, rechecks of held work, `lock`, `outbox`, `gate`, the rest in queue order.

**Doing a job:** if `job_receipts` has the key, complete it and stop. Otherwise do the work, and write the receipt in the same transaction as the result.

### Omega queue settings

- `leaseVisibilityMs: 60_000`, renewed every 15 s. The spec's "longer than the longest measurement" would mean waiting that long after every crash.
- **`maxAttempts: 1000`.** Each expired lease counts as an attempt. With the default of 3, our test job was dead-lettered after its fourth crash. A kill test would lose work.
- At boot, once `gp.lock` is held, no other worker can exist. Delete `queue.db` and rebuild it from `planJobs`. No lease has to run out.

## What blocks publishing

`publishBlockers(db)` returns a list. The outbox sender does nothing for `push_branch`, `open_checking_pr` and `promote_pr` unless it is empty. `mark_held` and `close_pr` are **never** blocked.

1. The night's `publishing_frozen` is 1.
2. A plant has a locked verdict and an unopened seal.
3. An audit result failed and has no incident.

## Money

```text
spent = sum(settled_usd where settled) + sum(reserved_usd where not settled)
```

1. Before launching, insert a reservation for the full cap. Refuse if `spent + cap > maxNightUsd`.
2. After the run, settle with the real cost.
3. **Cost unknown, file missing or `session_incomplete`: settle at the full cap.**
4. Never started (no process row): settle at 0, basis `never_started`.

`state.db` is the only authority. Omega's spend ledger forgets everything on restart, so it is created per agent call, with the reservation as its limit.

## Boot sequence

1. Take `gp.lock` (`O_EXCL`, holding PID and process start time). If another live process holds it, exit 4. If its owner is dead, replace it.
2. **Kill orphans.** For each `processes` row still `running`: if the process group exists **and** its start token matches, send SIGTERM, wait 5 s, send SIGKILL. The token matters, because process IDs are reused.
3. Open `state.db`, run `PRAGMA quick_check`, check the schema version.
4. Verify the event chain. A broken chain stops the boot with exit 5. Never repair it.
5. Bring `log.jsonl` up to date. Log `night.resumed`, and `gap.detected` with the time lost.
6. Settle open reservations.
7. Attempts left `running`: [Recovering Tirion](#recovering-tirion).
8. Omega journal: for each unfinished task call `planOmegaDurableTaskRecovery` with `staleAfterMs: 0`. Pass the unsafe steps to the next run as `takeOverStepIds`.
9. Rebuild the queue from `planJobs`, then start the lanes.

Publishing cannot start before step 9, and `publishBlockers` reads holds from disk.

### Recovering Tirion

In this order:

1. A `surgeon_runs` row exists: nothing to do.
2. `attempts/<attemptId>/patch.diff` and its `.sha256` exist and match: continue from the diff check.
3. The worktree has changes, and `result.json` exists with a finished outcome: continue from the diff.
4. Otherwise start again with the **same** session: `--session-id gp-<attemptId> --resume-existing`.
5. The session will not reopen: reset the worktree, start a new session with suffix `-r<n>`, and count one infrastructure failure.

A second launch needs a second reservation.

## Outside effects

Every outside effect is **look, act, look again**. Never "act and remember".

| Effect | Look first | Already there |
|---|---|---|
| Push | `git ls-remote <url> refs/heads/<branch>` | Same SHA: done. **Different SHA: stop, needs a person. Never force-push** |
| Open PR | List PRs with `head=<owner>:<branch>&state=all` | Found and the body marker matches: adopt its number |
| Promote, hold, clear, close | Read title, labels, state | Already as wanted: done |

Body marker: `<!-- growing-pains candidate=<candidateId> head=<headCommit> -->`.

**Check, send, check again.** Before a publish call, evaluate the release rule. After it returns, evaluate it again. If a hold appeared meanwhile, add `mark_held` immediately.

## Failpoints

`failpoint(name, "before" | "after")` kills the process with SIGKILL when `GP_FAILPOINT=<name>:<when>[:<nth>]` matches. SIGKILL is the point: no cleanup code runs. The variable is ignored, with a warning, when the night's mode is `live`.

| Failpoint | Added in |
|---|---|
| `tx.night_start` `tx.findings` `tx.causes` `spend.reserve` `tirion.spawn` `tirion.exit` `tx.candidate` `tx.check` `tx.verdict` `push.send` `pr.create` `tx.gate` `pr.promote` `tx.report` | M1 (14) |
| `tx.seal_open` | M7 |
| `pr.hold` `tx.hold_release` | M8 |

17 failpoints, before and after: **34 kill points**. M1 covers 28 of them against fakes.

**After each kill and restart, assert:**

1. The night finishes, and `gp verify-night` passes (from M5).
2. Every job key has exactly one receipt.
3. Every branch has at most one PR.
4. Spend never exceeds the limit.
5. The final candidates, verdicts, holds and outcomes equal those of a run that was never killed.
6. No publish call happened while a blocker was present.

**Honest wording:** one *unfinished* step may run again after a kill. A *finished* one never does. Say "no completed work is repeated", not "nothing runs twice".
