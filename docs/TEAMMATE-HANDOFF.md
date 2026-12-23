# Teammate handoff

**From:** Yuvraj's half (decides and remembers). **To:** the evidence half.

While reviewing the merged spec, we found that the §8 messages cannot carry what recall and the release rule need. This page lists what changes for you, what to build at the boundary, and what we must agree on. The full messages are in [03-CONTRACTS.md](03-CONTRACTS.md).

Nobody is blocked: Yuvraj's side uses a fake Skeptic until M9.

## Please answer these

| # | Decision | Suggested | If we do nothing |
|---|---|---|---|
| 1 | Accept contracts v2 below | Yes | Recall holds the wrong approvals |
| 2 | "One step beyond the target" is **200x** | Yes. A repair that is twice as fast on a linear problem is back at its original cost there | *Faster, not fixed* depends on a guess |
| 3 | `awkward/1/base` runs with **no** special case active. Each special is its own variant | Yes | "Ran the awkward world" could be mistaken for "checked ties" |
| 4 | The [base night policy](03-CONTRACTS.md#night-policy-version-1), and the blind spots left on purpose | Yes | The plants measure a policy nobody chose |
| 5 | The [names of the *not relevant* rules](03-CONTRACTS.md#specials) | Yes. Add yours if one is missing | A model or a guess could excuse a check |
| 6 | On Grade C there is no *profile* world, so **4** shapes are required, not 5 | Yes | The report overstates what was tested |

## What changed in the messages

| Change | Why |
|---|---|
| `schema` is 2, and every message has `producer` with `simulation` | Live mode must be able to refuse fakes |
| Every check names its **request** | "Passed on A, never run on B" could not be written down |
| Every check has **base and head** measurements | The release rule needs proof that the problem existed |
| Writes, the suite and stale answers are now **checks** | A fake exposed by the write check needs a check that can be "missing" |
| `status` comes with a `reason` or a `relevanceRule` | "Not run" and "not relevant" need a cause |
| `checkSetVersion` is gone from requests | Coverage is compared by check, never by version |
| `suggestedVerdict` is only logged | One place decides |
| New: `NightInputs`, `RankResult`, `PlantEnvelope`, `SealedAnswer` | The spec needs them but never defines them |

## The commands we call

JSON on stdin, JSON on stdout, logs on stderr. Exit 0 valid answer, 2 invalid request, 1 anything else.

| Command | Your package | Notes |
|---|---|---|
| `gp-skeptic prepare` | Harvester, Grower | Returns requests, worlds, grade, `datasetVersion` |
| `gp-skeptic rank` | Timekeeper | Returns findings with curves, and `leave_it_alone` |
| `gp-skeptic verify` | Skeptic | Runs exactly the checks asked for |
| `gp-skeptic reference` | Skeptic | Runs the whole catalogue |
| `gp-forger forge --sealed-dir DIR` | Forger | Confirms the plant first. Exit 3: nothing usable |

We also need `packages/crew/src/inspector/instructions.md`: your instructions for the Inspector (spec §7.2). Yuvraj's side runs it.

## Promises we rely on

1. **Same input, same statuses.** Near the budget, tell us the spread you see.
2. **Obey `GP_DEADLINE`.** Report unfinished checks as `not_run`, reason `out_of_time`, and exit 0.
3. **Nothing but JSON on stdout.**
4. **Survive SIGKILL.** We kill your process group in tests. A half-built world must never become a template.
5. **Cache the base** by `measurementId`. The same base is measured for every candidate.
6. **Only one heavy command runs at a time.** We make sure of it.

## The Forger

- Seal formula: [03-CONTRACTS.md, Plants](03-CONTRACTS.md#plants). The 32-byte nonce matters. Without it, anyone could hash each possible answer and compare.
- A fake must **fail at least one reference check**, and `exposedBy` lists every one it fails. "A wrong answer" is too narrow: slow writes and delayed problems give right answers.
- A good plant must pass everything.
- Send a patch, not a commit. We make the commit, so that real and planted ones have the same author, date and message.
- The patch must include a growth test, like a real repair.

## How we test together

Put valid and invalid samples in `packages/contracts/samples/`. Both sides run them in CI. In M9 we run [the contract tests](milestones/M09.md#m93-contract-tests-against-the-real-commands) against your commands. You can run them yourself before that.

## What you review

Spec §9 gives you the release rule, holds and seals: [release rule](02-ARCHITECTURE.md#the-release-rule), [recall](04-STATE-AND-RECOVERY.md#recall-precisely), [seals](03-CONTRACTS.md#plants). Please look hardest at two choices:

- **An approval is kept if it ran *any* check that would have exposed the fake,** not all of them.
- **If a check passed a fake and later fails it, we hold everything** and stop publishing, because the checker itself cannot be trusted.
