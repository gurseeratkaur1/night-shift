# 02 · Architecture

Yuvraj's half: it **decides and remembers**. The teammate's half makes the evidence and is reached only through two commands.

## Data flow

```text
gp night
  |
  |-- prepare, rank ------------> gp-skeptic        requests, worlds, findings
  |
  |-- Doctor (Omega agent) -----> causes + briefs   saved once, never regenerated
  |
  |-- Surgeon (Tirion) ---------> patch -> diff check -> repeatable commit
  |                                                        |
  |                         gp-forger -> plant commit ---->|
  |                                                        v
  |                                        [ one queue, all look alike ]
  |-- checks ------------------> gp-skeptic verify
  |-- Inspector (Omega agent)    accept / add checks / refuse
  |-- decideVerdict() ---------> VERDICT LOCKED
  |                                  |
  |                 real             |            plant
  |                  v                             v
  |   push, [checking] draft PR            seal opens, score
  |   SonarQube on this commit             a fake got through?
  |   release rule -> promote              -> holds, wider policy, rechecks
  |                  \                     /
  |                   v                   v
  |-- morning report <------- log.jsonl
```

## Who decides what

| Decision | Made by |
|---|---|
| Which requests share a cause, and what the brief says | Doctor (model) |
| How to change the code | Tirion (model) |
| Whether to run *extra* checks, or refuse | Inspector (model) |
| **The verdict** | `decideVerdict()`, plain code |
| **Whether a PR is promoted** | `releaseRule()`, plain code |
| **Which approvals are held** | `planRecall()`, plain code |
| How the report's sentences read | Night Editor (model), checked by code |

## Repo layout

```text
apps/night/src/
  cli.ts                 command parsing only
  commands/              one file per command
  loop.ts                lanes, planJobs, queue
  jobs/                  one handler per job kind
apps/report/src/         facts, claim guard, render, verify-night
packages/contracts/      zod schemas, deriveStatus, decideVerdict, samples/
packages/state/          db, ids, events, transitions, recall, seals, spend, failpoint
packages/crew/           doctor, inspector, night-editor, workflows, mailbox
packages/connectors/     tirion/, git/, github/, sonar/, skeptic-cli/, process/
packages/fakes/          fake skeptic, forger, tirion, github, sonar, model
bench/sample-app/        the target app with planted growth problems
bench/doctor-cases/      graded cases for the Doctor
tests/integration/       milestones/, acceptance/, kill/
runs/                    generated
```

`packages/fakes` is an addition to the spec's layout. It is the only place fakes may live, so live mode can refuse the whole package.

The teammate adds `packages/{harvester,grower,timekeeper,skeptic,forger,realism}`. **Nothing on Yuvraj's side imports them.** They are started as commands.

### Import rules, checked by a test

- `contracts` imports nothing from this repo.
- `state` imports `contracts` only.
- `connectors` and `crew` import `contracts` only. They receive what they need as arguments, and never open the database.
- Only `apps/night` connects the pieces.
- Only `apps/night/src/wiring/sim.ts` imports `packages/fakes`.

## Ports

Each outside system has one interface, one real implementation and one fake. **Both pass the same contract test.**

```ts
export interface SkepticPort {
  prepare(req: PrepareRequest): Promise<NightInputs>;
  rank(req: RankRequest): Promise<RankResult>;
  verify(req: VerifyRequest, deadline: Date): Promise<Observation>;
}
export interface ForgerPort {
  forge(req: ForgeRequest, sealedDir: string): Promise<PlantEnvelope | null>;
}
export interface SurgeonPort {
  run(job: SurgeonJob, signal: AbortSignal): Promise<SurgeonOutcome>;
}
export interface SurgeonJob {
  attemptId: string; sessionId: string; resume: boolean;
  worktree: string; runDir: string; prompt: string;
  allowedFiles: string[]; allowedNewFiles: string[];
  capUsd: number; timeoutS: number; maxModelRequests: number;
}
export interface SurgeonOutcome {
  finished: "ended" | "timeout" | "connection_lost" | "budget_cap" | "crashed";
  exitCode: number | null;
  costUsd: number | null;        // null means unknown: charge the full cap
  modelRequests: number | null;
  finalText: string;
}
export interface GitHostPort {
  remoteSha(branch: string): Promise<string | null>;
  push(sha: string, branch: string): Promise<void>;
  findPr(branch: string): Promise<PrState | null>;
  createDraftPr(input: { branch: string; title: string; body: string; labels: string[] }): Promise<PrState>;
  updatePr(number: number, change: { title?: string; body?: string; addLabels?: string[]; removeLabels?: string[]; comment?: string; close?: boolean }): Promise<void>;
}
export interface PrState {
  number: number; branch: string; headSha: string; title: string; body: string;
  labels: string[]; state: "open" | "closed"; draft: boolean;
}
export interface GatePort {
  read(prNumber: number, headCommit: string): Promise<GateResult>;
  rerunAnalysis(headCommit: string): Promise<void>;
}
export interface AgentPort {
  ask<T>(role: "doctor" | "inspector" | "night_editor", input: string, parse: (raw: string) => T, capUsd: number): Promise<{ value: T; costUsd: number }>;
}
export interface Clock { now(): Date; monotonicMs(): number; sleep(ms: number, signal?: AbortSignal): Promise<void> }
```

## Commands

`pnpm gp <command>`

| Command | Does | Exit codes |
|---|---|---|
| `doctor [--live]` | Checks Node, git, Tirion, the sandbox, Docker, tokens, disk space and sleep settings | 0 ok, 1 something failed |
| `night --sim [--scenario NAME]` | Everything faked. Prints SIMULATION. The default scenario is `basic` | 0 finished |
| `night --sim-skeptic [--scenario NAME]` | Real Tirion, GitHub and SonarQube, fake evidence | 0 finished |
| `night` | Live. Refuses fakes | 0 finished, 3 fake found, 4 another instance, 5 log damaged |
| `status` | One screen on the open night | 0 |
| `attempt --brief FILE` | One Surgeon attempt, outside a night | 0 patch accepted, 1 refused |
| `open-seal CANDIDATE` | Asks for a sealed answer. Used to prove the refusal | 0 opened, 6 refused |
| `drill recall` | A labelled recall drill with a narrower check | 0 |
| `eval doctor` | Grades the Doctor | 0 |
| `verify-night DIR` | Rebuilds the report from the log, offline, without keys | 0 match, 1 mismatch |

`night` resumes the open night if there is one. There is no separate resume command, so restarting after a crash cannot be done wrongly.

## The release rule

`releaseRule(snapshot, candidateId): { ok: boolean; failed: ReleaseClause[] }`. Pure. It returns **every** clause that failed.

| Clause | Evidence it needs |
|---|---|
| `real_work` | A `surgeon_runs` row whose `head_commit` is this commit, **and** no `plants` row |
| `reproduced` | A stored check where `base.ms > budgetMs` |
| `bent_and_locked` | A verdict row: `bent`, same `head_commit`, digest correct |
| `policy_covered` | Every family in tonight's policy has latest status `passed` or `not_relevant`, on every request |
| `no_hold` | No open hold |
| `not_frozen` | `publishBlockers()` is empty |
| `gate_passed` | Latest gate result is `passed` with `analysedCommit == head_commit` |
| `diff_in_scope` | The diff, computed again from git, stays inside the allowed files |
| `target_allowed` | The repo is in `target.allowlist` |

`policy_covered` compares **families**, never version numbers. That is the fix for A6.

Two versions are used:

- **Before opening the `[checking]` PR:** every clause except `gate_passed`.
- **Before promoting it:** every clause.

### A plant is refused twice, by separate code

1. `releaseRule` clause `real_work`, in `packages/state`. It needs *positive proof* of a Tirion run.
2. `assertPublishable`, in `packages/connectors/git`. It never reads the database. It checks that the commit exists in `work.git`. Plant commits exist only in `review.git`, which has no remote.

The database trigger `plants_get_no_pr` is a third barrier.

## The two-stage PR

| Stage | Title | Label | When |
|---|---|---|---|
| 1 | `[checking] <title>` | `gp:gating` | Verdict locked, every clause but the gate holds |
| 2 | `<title>` | `gp:ready` | Every clause holds |
| Held | `[held] <title>` | `gp:held` | A hold is open |
| Closed | `[withdrawn] <title>` | `gp:withdrawn` | Found faulty, or the gate failed |

- It stays a GitHub **draft** throughout. Nothing here ever marks a PR ready for review or merges it.
- While simulating evidence, every title also starts with `[SIMULATION]`.
- `sonar.mode: "branch_analysis"` restores the spec's order: push, wait for the gate, then open the PR. It needs a SonarQube plan that analyses branches.

## Omega: which piece, and why

| Piece | Used for |
|---|---|
| `createWorkQueue` | Dispatching every job |
| `defineWorkflow` + checkpoints | `repair-attempt`: brief → Tirion → diff check → growth test → commit → handoff |
| `runOmegaDurableTaskEpoch` | Push, open, promote, hold, close. One epoch per try |
| `SubagentSupervisor` | Running Tirion |
| Agent mailbox | Doctor → Surgeon → Skeptic, saved and acknowledged |
| `createSpendBudgetLedger` | A hard limit inside one agent call |
| `runModelGradedEval` | Grading the Doctor |
| `runAgent` | Doctor, Inspector, Night Editor |

A workflow covers one attempt and ends when the candidate is queued. From there the database owns the candidate, because a recall can change it from outside. Review jobs are the same for real and planted work, so they cannot be part of a workflow only real repairs have.

## Configuration

`gp.config.json`. Read once at the start. Its hash is stored with the night, and a changed file refuses to resume. **Amounts below are placeholders: set your own.**

<!-- example-config -->
```json
{
  "schema": 2,
  "target": {
    "repo": "OWNER/growing-pains-sample",
    "path": "../growing-pains-sample",
    "baseBranch": "main",
    "allowlist": ["OWNER/growing-pains-sample"],
    "suiteCommand": ["pnpm", "test"],
    "growthTestCommand": ["pnpm", "vitest", "run", "tests/growth"],
    "forbiddenFiles": ["package.json", "pnpm-lock.yaml", ".github/**", "sonar-project.properties", "tests/api/**", "gp.config.json", ".tirion/**"]
  },
  "budgetMs": 500,
  "maxWriteRatio": 1.2,
  "scales": [1, 10, 100, 200],
  "basePolicy": [
    "seed/1/suite", "awkward/1/base",
    "wide/100/base", "wide/200/base", "wide/100/write_cost",
    "popular_few/100/base", "popular_few/200/base",
    "whale/100/base", "whale/200/base"
  ],
  "limits": {
    "maxNightUsd": 20,
    "attemptCapUsd": 2,
    "agentCallCapUsd": 0.25,
    "attemptsPerCause": 3,
    "infraRetries": 5,
    "probesPerCandidate": 4,
    "tirionTimeoutS": 1500,
    "tirionMaxModelRequests": 80
  },
  "plants": {"maxShare": 0.2, "goodShare": 0.33, "seed": 41},
  "audit": {"sampleRate": 0.25, "closingCount": 2},
  "skepticCommand": ["gp-skeptic"],
  "forgerCommand": ["gp-forger"],
  "sonar": {"mode": "two_stage", "organization": "ORG", "projectKey": "KEY", "pollS": 30, "timeoutS": 1200},
  "models": {
    "doctor": "anthropic:MODEL_ID",
    "inspector": "anthropic:MODEL_ID",
    "nightEditor": "anthropic:MODEL_ID",
    "pricesPerMillionUsd": {"anthropic:MODEL_ID": {"input": 0, "output": 0}}
  }
}
```

Secrets come only from the environment: `GP_GITHUB_TOKEN`, `SONAR_TOKEN`, and the model key. `gp doctor --live` refuses prices of 0.

## Technical choices

| Choice | Reason |
|---|---|
| Node 22.18 or later runs `.ts` files directly | No build step. Checked with a pnpm workspace on 22.24.0. Imports need the `.ts` ending, and `enum` and parameter properties are not allowed: set `erasableSyntaxOnly` |
| `node:sqlite` | Built in. It prints an experimental warning on Node 22, which is harmless |
| zod strict objects | Unknown keys are refused |
| vitest with lcov | SonarQube reads lcov |
| `@future-agi/omega-core`, `-sdk`, `-memory` at exactly `1.9.0` | Behaviour in [05](05-EXTERNAL-TOOLS.md) was tested on this version |
