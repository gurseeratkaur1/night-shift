# Open points for Yuvraj

From the evidence half (T1 to T7). Each line says what we built, so nothing waits for an answer.
`docs/03-CONTRACTS.md` was not changed.

## Gaps in the contracts

| # | Gap | What we do for now |
|---|---|---|
| G-1 | No message says how to install, migrate, start and test the target app | Read `gp.target.json` from the target repo at the base commit. `GP_TARGET_CONFIG` can point to another file |
| G-2 | `evidence` is relative to "the run folder", but no message names that folder | Use `GP_RUN_DIR`, or `runs/local` if it is not set |
| G-3 | "The whole catalogue" for `reference` is not listed | `popular_few`, `whale`, `wide`, `even`, and `profile` if it exists, each at 10, 100 and 200 `base`; `awkward/1/` with `base`, `ties`, `blanks`, `empty`, `duplicates`, `long_text`; `wide/100/write_cost`; `seed/1/stale_answer`; `seed/1/suite` |
| G-4 | `rank` has no label for a request that climbs but stays within budget | `leave_it_alone`, with the climb explained in `why` |
| G-5 | Exit code 3 exists only for `gp-forger` | `gp-skeptic` uses 0, 1 and 2 only |

## Unclear places in the contracts

| # | Place | What we do for now |
|---|---|---|
| C-1 | The example observation reports `seed/1/suite/*`, which the example verify request does not ask for. As a pair they break the `unasked-check` rule | Keep both examples as they are. Our test adds the suite to the request before it compares them |
| C-2 | `sameAnswer: false` stands for both `answer_changed` and `stale_answer`, so `deriveStatus()` cannot tell them apart from the numbers | On a `stale_answer` check it means `stale_answer`, unless the reported reason is `answer_changed`. On every other check it means `answer_changed` |
| C-3 | A `failed` check may have no measurement, for example when the repaired app crashes | `deriveStatus()` keeps the reported status. It refuses `passed` without the numbers |

## To compare when we combine

| # | Point | What we do for now |
|---|---|---|
| S-1 | Our bench app and your sample app share four endpoint names. Ours needs `/export?customerId=<id>` and returns that customer's newest 2,000 orders | Our tools read calls from the request pack, so another form of `/export` should work. Please tell us how yours is called |

Our `packages/contracts` is a working copy. Yours replaces it when we combine (plan, Task 9). Please compare C-2 and C-3
with your `deriveStatus()`, because both sides must get the same status.
