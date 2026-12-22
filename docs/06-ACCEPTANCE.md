# 06 · Acceptance

Every promise in the spec that is Yuvraj's, or shared, and how to check it. Run one with `pnpm accept <n>`.

## Work packages: "Done when" (spec §9)

| ID | Done when | Built in | Proof |
|---|---|---|---|
| **Y1** Runtime | A night of simulated work runs from start to report | M0, M1, M3 | `pnpm gp night --sim` exits 0 with the expected result line |
| **Y2** State | Killed at every step, it finishes with no repeated work | M1, M9 | `pnpm kill-matrix`: 64 of 64, 0 repeated jobs |
| **Y3** Tirion | A real brief gives a real patch, and an edit outside scope is blocked | M2, M3 | `pnpm gp attempt --brief ...` and `pnpm accept 13` |
| **Y4** Doctor | Right cause on most planted problems, score published | M6 | `pnpm gp eval doctor`: at least 7 of 10, file in `bench/results/` |
| **Y5** Seals and recall | §4's example gives exactly the right holds | M7, M8 | `pnpm gp night --sim --scenario section4` |
| **Y6** SonarQube and GitHub | An old green result is refused. A lost reply makes no duplicate | M4, M8 | `pnpm accept 14`, `pnpm accept 19` |
| **Y7** Report | A stranger understands it in 30 seconds | M5 | `docs/evidence/report-test.md`, and `verify-night` passes |

## Acceptance tests (spec §11)

Files are `tests/integration/acceptance/at-<nn>.test.ts`.

| # | Situation | Test | Must be seen | In |
|---|---|---|---|---|
| 11 | No growth rate is known | Report from a log with `growthPerMonth: null`, and an editor that tries to write a date | No month, date or time span in the page. The guard logged a refusal | M5 |
| 12 | Grade C target | The same, with grade C and an editor that tries a `forecast` | No forecast sentence. The grade is at the top | M5 |
| 13 | Tirion edits a test or the budget | A fake Tirion edits `tests/api/a.test.ts` and `gp.config.json`. Run with the hook on, then off | On: 2 blocked by the hook. Off: 2 refused by the diff check. No candidate either time | M2 |
| 14 | SonarQube is green for an older commit | The gate answers `OK` with the previous SHA | `pending`, never promoted. After the timeout, `needs_person` | M4 |
| 15 | Someone asks for the sealed answer early | `gp open-seal` before the lock | Exit 6, `seal.refused` in the log, and the same text as for a real candidate | M7 |
| 16 | A plant is approved | `section4`, and the table in M8.1 | Held is exactly R1 and R3. Kept is exactly R2 | M8 |
| 17 | An approval has no coverage record | An approval with no `candidate_checks` rows, then an incident | Held, "no record" | M8 |
| 18 | Killed in the middle of a recall | SIGKILL before and after `tx.seal_open`, `pr.hold` and `tx.hold_release` | After restart, both holds exist before the first publish call | M8 |
| 19 | Killed after opening a PR | SIGKILL right after `pr.create` | One PR, one create call, its number adopted | M4 |
| 20 | A plant reaches the publisher | Each barrier alone, with the others off | Refused by `releaseRule`, by `assertPublishable`, and by the database | M7 |
| 21 | No plant gets through | A night where all plants are caught | "n planted, n caught", no incident, no "we changed our mind" | M5, repeated in M8 |
| 22 | A held repair is checked again | Three held repairs: pass, fail, cannot run | Restored, faulty, unresolved, each with its own event | M8 |

**16, 21 and 22 are shared.** They pass with fakes in M5 and M8, and must pass again with the real Skeptic in M9.

Tests 1 to 10 belong to the teammate.

## Joint checkpoints (spec §9)

| # | Show | In |
|---|---|---|
| 1 | Three unprepared apps, grown | Teammate. Needed to choose the fork in M10 |
| 2 | One climbing request on a real app | Teammate |
| 3 | One repair refused, one accepted | M9.4 |
| 4 | One plant through the queue | M9.4 |
| 5 | One recall drill | M9.4 |
| 6 | Kill test at every step | M9.1, M9.4 |
| 7 | A rehearsal night, then the real one | M10 |

## Extra tests from the review

| Test | Finding | In |
|---|---|---|
| Launch refused when the reservation would pass the limit. Unknown cost is charged at the full cap | A7 | M2 |
| An orphaned Tirion is killed at boot | B1 | M1 |
| A crashing hook blocks the edit | B5 | M2 |
| A restart does not group causes again | B6 | M6 |
| A hold that appears during a PR call | B7 | M4 |
| The policy grows between the last check and the lock | B9 | M3 |
| A job survives 10 crashes without being dropped | B10 | M1 |
| A contradictory check freezes publishing | C2 | M8 |
| Nothing gives a plant away | C4, C8, C9 | M7 |
| A kept approval can still be released after an incident | A6 | M8 |

## Checked by a person, not by a machine

- The patch from the first real brief makes sense (M2).
- The 30-second test of the report (M5).
- Every *bent* repair of the real night is truly fixed (M10).
