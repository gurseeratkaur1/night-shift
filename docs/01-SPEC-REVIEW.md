# 01 · Spec review

Problems found in the merged spec, and the decision taken for each. **Where this file and the spec differ, this file wins.** Section numbers (§) refer to the spec.

Evidence marked *tested* or *docs* is listed with links in [05-EXTERNAL-TOOLS.md](05-EXTERNAL-TOOLS.md).

## A. Blockers: the design does not work as written

### A1. The release rule waits for a gate that cannot run
- **Spec:** §7.6 opens a draft PR only after SonarQube passes.
- **Problem:** on SonarQube Cloud's free plan, only `main` and PRs into `main` are analysed (*docs*). No PR means no result, so nothing would ever be released.
- **Decision:** a two-stage PR. Open a draft titled `[checking]`, then promote it when the whole rule holds. See [02](02-ARCHITECTURE.md#the-two-stage-pr).
- **Cost:** a person can see a PR that has not passed yet. The title and label say so.

### A2. Coverage needs a different kind of analysis
- **Spec:** §7.5 relies on coverage of changed lines.
- **Problem:** SonarQube's automatic analysis has no coverage (*docs*).
- **Decision:** analysis from CI with lcov, in our repo and the target. Automatic analysis off.

### A3. The coverage grid has no request
- **Spec:** §8 records world, size and special.
- **Problem:** "passed on request A, never run on request B" cannot be written down, so a recall would hold the wrong approvals.
- **Decision:** every check names its request. A family must pass on **all** of a candidate's requests.

### A4. There is no base result
- **Spec:** §8 stores one result per check, yet §7.6 needs "the problem was reproduced on the original commit".
- **Decision:** each check stores `base` and `head`. This also gives the before-and-after curves.

### A5. Some checks sit outside the grid
- **Spec:** `writeCostRatio` and `suite` are separate fields, but §6.1 has a fake exposed by the write check.
- **Problem:** if that fake got through, there would be no "missing check" to look for.
- **Decision:** writes, the suite and stale answers become ordinary checks.

### A6. One incident would block every good repair
- **Spec:** §6.4 widens the check set, §7.6 needs every current check passed, and verdicts carry a `checkSetVersion`.
- **Problem:** after one incident, every *kept* approval belongs to an old version and could never ship.
- **Decision:** compare families, never versions. Later results are appended. Locked verdicts never change.

### A7. The spending limit does not see Tirion
- **Spec:** §7.1 controls spending with `createSpendBudgetLedger`.
- **Problem:** it counts only Omega's own model calls, and forgets everything on restart (*tested*). Tirion is the largest cost.
- **Decision:** reservations in our database, for Tirion and agents alike. Unknown cost is charged at the full cap.

### A8. The "one empty commit" fix breaks the exact-commit rule
- **Spec:** Appendix C wakes SonarQube with one empty commit. §7.6 ties the verdict and the gate to one exact commit.
- **Problem:** an empty commit has a new SHA. It would pass a gate for a commit nobody checked, or need a complete new review.
- **Decision:** ask GitHub to rerun the workflow once. If that fails: *needs a person*.

## B. Crash and safety gaps

| # | Gap | Evidence | Decision |
|---|---|---|---|
| B1 | Killing the crew leaves Tirion editing and spending | *Tested* with Omega's supervisor | Record its process group. Boot kills it first |
| B2 | A restart inside Omega's step claim returns *failed*, so it looks broken | *Tested* | `planOmegaDurableTaskRecovery`, then `takeOverStepIds` |
| B3 | §7.1 wants a lease longer than the longest measurement. Every crash would then wait that long | §7.1, Appendix C | 60 s lease, renewed every 15 s, and one instance at a time |
| B4 | A new Omega epoch repeats steps that had succeeded | *Tested* | Every outside step looks before it acts |
| B5 | **Tirion's hook fails open.** Any exit other than 2 lets the edit through | *Docs* | `onFailure: "block"`, hook files outside the worktree. The diff check is the second layer |
| B6 | §7.3 builds attempt IDs from a cause that a model grouped. Grouping again would give new IDs, branches and PRs | §7.3 | The cause ID comes from the base commit and request names. Grouping is saved once |
| B7 | A hold can appear while a PR call is in flight | §7.6 checks only before | Check, send, check again |
| B8 | §6.4 puts GitHub actions "in one database transaction" | Not possible | The transaction writes holds and an outbox. GitHub calls follow |
| B9 | A candidate being checked during an incident would lock on the old policy | §6.4 | The lock transaction reads the policy again |
| B10 | Omega counts an expired lease as an attempt, so repeated crashes kill a job for good | *Tested*: dead after the 4th crash | `maxAttempts: 1000`. Our own table counts attempts |
| B11 | A plant's miss could be known but not yet recorded | §6.4 | Opening the seal and creating the holds are one transaction. An unopened seal blocks publishing |

## C. Gaps in the hidden test

| # | Gap | Decision |
|---|---|---|
| C1 | A plain hash of "fake, recipe X" can be found by trying every answer | A 32-byte random nonce in each seal |
| C2 | A fake passes a check that **was** run. There is no missing check | The checker is unsound. Repeat once, then hold everything, freeze publishing, tell a person |
| C3 | *Not relevant* could shield an approval from recall | Only code may set it, with a named rule. If the fake itself was marked not relevant, the others are held |
| C4 | A fake is a near copy of a repair the Inspector saw earlier | One candidate per fresh context, no tools, no history |
| C5 | §6.1 wants "a concrete wrong result", but slow-write and delayed fakes give right answers | A fake must fail at least one reference check |
| C6 | "Refused twice, by separate code" is one check if both ask the same table | The release rule needs proof of a Tirion run. The publisher needs the commit in a repo that never holds plants |
| C7 | A flaw may be exposed by several checks. "Which check would have caught it" has no single answer | Hold an approval that ran **none** of them. Add only the cheapest |
| C8 | Commit time, author or message could reveal a plant | Every commit uses the same fixed metadata |
| C9 | The event log itself could reveal a plant while the Inspector works | Plant status first appears in `seal.opened`. The Inspector never gets the log |

## D. Ambiguities, and what was chosen

| Question | Choice |
|---|---|
| **Who decides the verdict?** §7.2 says the Inspector signs and also that code decides | Code. The Inspector adds checks or refuses. A refusal means *needs a person* |
| **"One step beyond"** the target | 200x. A repair that is only twice as fast on a linear problem is back at its original cost there. **Teammate must agree** |
| **Workflow or database?** | A workflow covers one attempt until the candidate is queued. Then the database owns it |
| **Is "held" a state?** | No. It is a separate record, so a restore has nothing to undo |
| **What is an attempt?** | 3 per cause. Provider failures do not count, up to 5. A repair found faulty by recall gets one more |
| **"New evidence"** for a retry | A digest of the evidence must differ from every earlier attempt on that cause |
| **A repair that changes nothing** has no verdict in §5.6 | *Faster, not fixed*, with the reason `no_improvement`. The report says "not fixed" |
| **The app's tests fail** on the repair | *Changed the answer*, reason `suite_failed`. More skipped tests than before counts too |
| **Index repairs in one PR** (§15) | Kept separate. One hold would withdraw them all |
| **Timed runs** | One heavy job at a time. Tirion never runs beside a measurement |
| **"About 20%" planted** | Share of night-check minutes. Reference checks are reported apart |
| **Two repairs touching one file** | Each is checked alone against the base. The report says the combination is untested |
| **"All 5 required shapes"** in §13, on a Grade C night | *Profile* needs a real profile, which Grade C lacks. Grade C then has **4** required shapes. The report counts the worlds that ran |
| **"The target is a repo the team controls"** | An explicit allow-list in the config |
| **"Leave it alone"** | A label on a finding, not on a candidate |
| **Vortex** | Not used. It needs a separate subscription |
| **A closing audit "runs before the report"** | It checks a set number of published, never-audited repairs. If time runs out, the report says how many were not audited |

## E. Missing edge cases, now covered

| Case | Where |
|---|---|
| Laptop sleeps | M5: gap events and wall-clock check |
| Disk full during a write | M1: the transaction rolls back, the night stops with a clear message |
| The remote branch exists with other content | M4: stop, never force-push |
| A person closes or edits our PR during the night | M4: respect it, never reopen |
| `main` moves during the night | M4: the base commit is fixed. The report says how far behind it is |
| Tirion changes nothing, or only adds a test | M2: `empty_patch` or `test_only`, counts as an attempt |
| Tirion commits by itself | M2: the diff is taken against the base commit, not `HEAD` |
| Renames, symlinks, file modes, submodules, ignored files | M2: refused by the diff check |
| The growth test passes on the old code | M2: refused, it proves nothing |
| Two causes give the same patch | M3: same commit, same candidate |
| The model returns broken JSON | M6, M7: one repair try, then fail safely |
| Source text tells the model what to do | M6, M7: source is wrapped as data. Agents have no tools |
| No plant gets through | M5: said plainly, no invented incident |
| Nothing climbs | M5: "everything coped" is a valid report |

## F. The deadline

[Night Shift's rules](https://www.wemakedevs.org/hackathons/nightshift) say submissions close on 23 December 2026 at 11:59 PM IST, with a public repo and a log of at least 6 untouched hours in `runs/`. These docs follow your choice to build the full spec and not cut for that date. The first point with a complete loop is the end of M5.
