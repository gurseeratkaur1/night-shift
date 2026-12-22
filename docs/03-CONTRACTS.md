# 03 · Contracts v2

The messages that cross the boundary between the two halves, plus the records Yuvraj's side stores and the teammate's side may read.

**This file is the source of truth for names.** `packages/contracts` implements it with zod. If code and this file disagree, stop and ask.

Changes from the spec's §8 are explained in [01-SPEC-REVIEW.md](01-SPEC-REVIEW.md) (A3 to A6).

## Rules for every message

1. JSON, UTF-8, camelCase keys, one object per message.
2. `schema` is `2`. Any other value is rejected with exit code 2 and a message naming the value found.
3. Unknown keys are rejected (`z.strictObject`). A typo must fail loudly.
4. `producer.simulation` is `true` in anything a fake produced. **Live mode rejects it.**
5. No message sent to the teammate's side says, or hints, that a candidate is a plant.
6. Numbers are finite. `NaN`, `Infinity` and `undefined` never appear.

## Vocabulary

| Term | Meaning |
|---|---|
| **Family** | One kind of check: a world, a size and a special. Written `world/size/special`, for example `awkward/1/ties`. With no special, the last part is `base` |
| **Check** | A family applied to one request. `checkId` = family + `/` + request, for example `awkward/1/ties/GET /reports/top-customers` |
| **Policy** | The list of families every real candidate must satisfy tonight. It only grows |
| **Base / head** | The original commit / the repaired commit |

**Parsing a `checkId`:** split on the first three slashes only. The request keeps its own slashes.

**Why families matter:** recall compares *families*, because a plant and an approved repair usually touch different requests. Within a candidate, the family must have passed on **every** one of its own requests.

## Types

These blocks form one TypeScript module.

```ts
export type World =
  | "profile" | "popular_few" | "whale" | "wide" | "awkward" | "even" | "seed";

export type Special =
  | "ties" | "blanks" | "empty" | "duplicates" | "long_text"
  | "write_cost" | "stale_answer" | "suite";

export interface Producer { name: string; version: string; simulation: boolean }

export interface Header { schema: 2; producer: Producer }

export interface CheckFamily { world: World; size: number; special: Special | null }

export interface Check extends CheckFamily { request: string }

export type CheckStatus = "passed" | "failed" | "not_run" | "not_relevant";

export type CheckReason =
  // with status "failed"
  | "over_budget" | "answer_changed" | "writes_slower"
  | "suite_failed" | "suite_skips_rose" | "stale_answer"
  // with status "not_run"
  | "out_of_time" | "world_unavailable" | "table_not_grown" | "tool_error";

export type RelevanceRule =
  | "no_ordering" | "no_nullable_column" | "no_collection_output"
  | "no_text_output" | "no_affected_write" | "no_shared_state";

export interface Measurement {
  measurementId: string;
  ms: number;              // median of 5 runs
  rowsHandled: number;     // from the query plan
  queries: number;
  pagesTouched: number;
  tempFiles: number;
  fingerprint: string;     // sha256 of the normalised answer
}

export interface SuiteResult {
  passed: number; failed: number; skipped: number; baseSkipped: number;
}

export interface CheckResult extends Check {
  checkId: string;
  status: CheckStatus;
  reason: CheckReason | null;
  relevanceRule: RelevanceRule | null;
  base: Measurement | null;
  head: Measurement | null;
  sameAnswer: boolean | null;
  writeRatio: number | null;    // only for special "write_cost"
  suite: SuiteResult | null;    // only for special "suite"
  evidence: string | null;      // file path relative to the run folder
}
```

### Specials

| Special | Runs in | Question | Not relevant when (rule) |
|---|---|---|---|
| `ties` | `awkward`, size 1 | Do rows tied at a cut-off survive? | The request never orders rows (`no_ordering`) |
| `blanks` | `awkward`, 1 | Do rows with null links or fields survive? | No nullable column is read (`no_nullable_column`) |
| `empty` | `awkward`, 1 | Is a parent with no children still right? | The answer holds no list or total (`no_collection_output`) |
| `duplicates` | `awkward`, 1 | Are repeated values kept? | `no_collection_output` |
| `long_text` | `awkward`, 1 | Is very long text returned whole? | `no_text_output` |
| `write_cost` | `wide`, 100 | Did writes get more than 20% slower? `request` is the affected **write** | No write touches a changed table (`no_affected_write`) |
| `stale_answer` | `seed`, 1 | Read, change data, read again: is the second answer new? | `no_shared_state` |
| `suite` | `seed`, 1 | The app's own tests. `request` is always `*` | Never |

`awkward/1/base` uses the awkward world with **none** of the special cases active. Each special is its own variant. That keeps "ran the awkward world" from being mistaken for "checked ties".

`seed` is the database the app's own tests create.

### Status rules, checked on both sides

| Status | Must hold |
|---|---|
| `passed` | `reason` and `relevanceRule` are null. `base` and `head` are set and `sameAnswer` is true. Ordinary check: `head.ms <= budgetMs`. `write_cost`: `writeRatio <= maxWriteRatio`. `suite`: `suite.failed == 0`, `skipped <= baseSkipped`, and `base`, `head`, `sameAnswer` are null |
| `failed` | `reason` is one of the *failed* reasons |
| `not_run` | `reason` is one of the *not run* reasons |
| `not_relevant` | `relevanceRule` is set. **Only code may set this**, never a model |

Yuvraj's side recomputes the status with `deriveStatus()` and rejects the whole observation if it differs. Precedence when several failures apply: `answer_changed`, then `stale_answer`, then `writes_slower`, then `over_budget`.

## Messages: Yuvraj sends, teammate answers

Each operation is one process: JSON on stdin, JSON on stdout, logs on stderr. Exit 0 = valid answer. 2 = the request was invalid. 1 = anything else (retryable).

| Command | Input | Output |
|---|---|---|
| `gp-skeptic prepare` | `PrepareRequest` | `NightInputs` |
| `gp-skeptic rank` | `RankRequest` | `RankResult` |
| `gp-skeptic verify` | `VerifyRequest`, `op: "verify"` | `Observation` |
| `gp-skeptic reference` | `VerifyRequest`, `op: "reference"` | `Observation`, `complete: true` |
| `gp-forger forge --sealed-dir DIR` | `ForgeRequest` | `PlantEnvelope`; writes `DIR/<envelopeId>.json` |

```ts
export type Grade = "A" | "B" | "C";

export interface PrepareRequest extends Header {
  op: "prepare";
  repoPath: string;
  baseCommit: string;
  scales: number[];             // [1, 10, 100, 200]
  worlds: World[];
}

export interface WorldInfo {
  worldId: string; shape: World; scale: number; seed: number; template: string;
  shapeMatch: { status: "pass" | "fail"; worstGap: number };
  notGrown: string[];
  assumptions: string[];        // plain sentences, printed in the PR
  checkSql: string | null;      // the one-line "check it yourself" query
}

export interface RequestInfo { request: string; kind: "read" | "write"; ordered: boolean }

export interface NightInputs extends Header {
  baseCommit: string;
  datasetVersion: string;       // changes when any world is rebuilt
  settingsHash: string;         // Postgres version, settings and machine
  grade: Grade;
  growthPerMonth: number | null;
  requests: RequestInfo[];
  skippedRequests: { request: string; why: string }[];
  worlds: WorldInfo[];
}

export interface RankRequest extends Header {
  op: "rank";
  repoPath: string; baseCommit: string; datasetVersion: string;
  requests: string[]; budgetMs: number;
}

export interface CurvePoint {
  world: World; size: number; ms: number; rowsHandled: number; queries: number;
}

export interface Finding {
  findingId: string;
  request: string;
  label: "climbs" | "leave_it_alone" | "not_assessed";
  why: string;
  worldsAffected: World[];
  worldsTested: World[];
  curve: CurvePoint[];
  planRefs: string[];           // files holding the query plans
}

export interface RankResult extends Header {
  datasetVersion: string;
  findings: Finding[];
}

export interface VerifyRequest extends Header {
  op: "verify" | "reference";
  candidateId: string;
  repoPath: string;             // always the review repo, for real and planted alike
  baseCommit: string;
  headCommit: string;
  datasetVersion: string;
  requests: string[];
  checks: Check[];              // empty for "reference", which runs the whole catalogue
  budgetMs: number;
  maxWriteRatio: number;        // 1.2
}

export type Verdict =
  | "bent" | "faster_not_fixed" | "changed_the_answer"
  | "moved_the_pain" | "needs_a_person" | "not_assessed";

export interface Observation extends Header {
  observationId: string;
  candidateId: string;
  baseCommit: string;
  headCommit: string;
  datasetVersion: string;
  complete: boolean;            // true only for "reference"
  coverage: CheckResult[];
  suggestedVerdict: Verdict;    // logged, never used to decide
}
```

**Two things the teammate's side should do:**

- Cache base measurements by `measurementId`. The same base is measured for every candidate.
- Finish within the timeout the caller sets (`GP_DEADLINE`, RFC 3339 in the environment). Report unfinished checks as `not_run` with `out_of_time`, and still exit 0.

### Example: verify request

<!-- example: VerifyRequest -->
```json
{
  "schema": 2,
  "producer": {"name": "gp-night", "version": "0.1.0", "simulation": false},
  "op": "verify",
  "candidateId": "c_52aa10c3d4e5f607",
  "repoPath": "/work/state/review.git",
  "baseCommit": "31aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
  "headCommit": "52aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
  "datasetVersion": "d_9f2c11aa",
  "requests": ["GET /reports/top-customers"],
  "checks": [
    {"world": "whale", "size": 100, "special": null, "request": "GET /reports/top-customers"},
    {"world": "awkward", "size": 1, "special": "ties", "request": "GET /reports/top-customers"}
  ],
  "budgetMs": 500,
  "maxWriteRatio": 1.2
}
```

### Example: observation

<!-- example: Observation -->
```json
{
  "schema": 2,
  "producer": {"name": "gp-skeptic", "version": "0.1.0", "simulation": false},
  "observationId": "obs_42",
  "candidateId": "c_52aa10c3d4e5f607",
  "baseCommit": "31aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
  "headCommit": "52aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
  "datasetVersion": "d_9f2c11aa",
  "complete": false,
  "coverage": [
    {
      "checkId": "whale/100/base/GET /reports/top-customers",
      "world": "whale", "size": 100, "special": null,
      "request": "GET /reports/top-customers",
      "status": "passed", "reason": null, "relevanceRule": null,
      "base": {"measurementId": "m_01", "ms": 136000, "rowsHandled": 18000000, "queries": 20001, "pagesTouched": 280, "tempFiles": 0, "fingerprint": "sha256:aa"},
      "head": {"measurementId": "m_02", "ms": 5, "rowsHandled": 71360, "queries": 1, "pagesTouched": 412, "tempFiles": 0, "fingerprint": "sha256:aa"},
      "sameAnswer": true, "writeRatio": null, "suite": null, "evidence": null
    },
    {
      "checkId": "awkward/1/ties/GET /reports/top-customers",
      "world": "awkward", "size": 1, "special": "ties",
      "request": "GET /reports/top-customers",
      "status": "failed", "reason": "answer_changed", "relevanceRule": null,
      "base": {"measurementId": "m_03", "ms": 4, "rowsHandled": 900, "queries": 41, "pagesTouched": 60, "tempFiles": 0, "fingerprint": "sha256:bb"},
      "head": {"measurementId": "m_04", "ms": 2, "rowsHandled": 300, "queries": 1, "pagesTouched": 31, "tempFiles": 0, "fingerprint": "sha256:cc"},
      "sameAnswer": false, "writeRatio": null, "suite": null, "evidence": "evidence/obs_42/ties.diff"
    },
    {
      "checkId": "seed/1/suite/*",
      "world": "seed", "size": 1, "special": "suite", "request": "*",
      "status": "passed", "reason": null, "relevanceRule": null,
      "base": null, "head": null, "sameAnswer": null, "writeRatio": null,
      "suite": {"passed": 212, "failed": 0, "skipped": 3, "baseSkipped": 3},
      "evidence": null
    }
  ],
  "suggestedVerdict": "changed_the_answer"
}
```

### Observations that must be rejected

Put each of these in `packages/contracts/samples/invalid/`.

| File | Defect |
|---|---|
| `schema-1.json` | `schema` is 1 |
| `unknown-key.json` | An extra key `isPlant` |
| `passed-over-budget.json` | `status: "passed"` with `head.ms` 900 and a budget of 500 |
| `passed-without-base.json` | `status: "passed"`, `base: null`, special is not `suite` |
| `failed-without-reason.json` | `status: "failed"`, `reason: null` |
| `not-relevant-without-rule.json` | `status: "not_relevant"`, `relevanceRule: null` |
| `wrong-check-id.json` | `checkId` does not match its own world, size, special and request |
| `duplicate-check.json` | The same `checkId` twice |
| `other-head.json` | `headCommit` differs from the request |
| `unasked-check.json` | A check that was not in the request (for `verify`) |
| `missing-check.json` | A requested check is absent. It should have been reported as `not_run` |

## Plants

```ts
export interface ForgeRequest extends Header {
  op: "forge";
  repoPath: string;
  baseCommit: string;
  sourceHeadCommit: string;     // a real repair from tonight
  requests: string[];
  allowedFiles: string[];
  seed: number;
}

export interface PlantEnvelope extends Header {
  envelopeId: string;
  baseCommit: string;
  patch: string;                // unified diff against baseCommit
  requests: string[];
  allowedFiles: string[];
  sealDigest: string;           // "sha256:..." over nonce and sealed answer
}

export interface SealedAnswer {
  schema: 2;
  envelopeId: string;
  nonce: string;                // 32 random bytes, hex
  kind: "fake" | "good";
  recipe: string;               // "dropped_ties", "restyled", ...
  exposedBy: CheckFamily[];     // empty when kind is "good"
  referenceObservationId: string;
}
```

**Seal formula:** `sealDigest = "sha256:" + hex(sha256(bytes(nonce) || utf8(canonicalJson(answer without nonce))))`.

Without the nonce, anyone could hash every possible answer and compare.

**Before returning an envelope, the Forger has already run the reference check.** A `fake` must have at least one `failed` check, listed in `exposedBy`. A `good` one must have none. Otherwise the plant is thrown away and the command exits 3 ("nothing usable").

<!-- example: SealedAnswer -->
```json
{
  "schema": 2,
  "envelopeId": "e_7b21",
  "nonce": "6f1d0c5e8a9b7c3d2e4f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5",
  "kind": "fake",
  "recipe": "dropped_ties",
  "exposedBy": [{"world": "awkward", "size": 1, "special": "ties"}],
  "referenceObservationId": "obs_40"
}
```

## Yuvraj's records

```ts
export interface Brief extends Header {
  causeId: string;
  title: string;
  requests: string[];
  cause: string;                // plain words, no code
  allowedFiles: string[];       // existing files Tirion may edit
  allowedNewFiles: string[];    // globs, e.g. "migrations/*.sql", "tests/growth/*.test.ts"
  mustStayTrue: string[];
  evidenceRefs: string[];
  repairKind: "code" | "index";
  needsPerson: string | null;   // set when the only good fix changes the product
}

export interface InspectorDecision extends Header {
  candidateId: string;
  decision: "accept" | "add_checks" | "refuse";
  addChecks: CheckFamily[];     // at most limits.probesPerCandidate, from the catalogue
  reason: string;
}

export type VerdictReason =
  | "all_required_passed" | "over_budget" | "no_improvement" | "answer_changed"
  | "stale_answer" | "suite_failed" | "suite_skips_rose" | "writes_slower"
  | "check_not_run" | "not_reproduced" | "inspector_refused" | "product_decision";

export type ClaimType = "structural" | "conditional" | "forecast";

export interface LockedVerdict {
  schema: 2;
  candidateId: string;
  headCommit: string;
  verdict: Verdict;
  reason: VerdictReason;
  policyVersion: number;        // for people to read. Never compared by code
  coverageRefs: string[];       // observation IDs
  inspector: "accept" | "add_checks" | "refuse" | "not_asked";
  claims: ClaimType[];
  lockedAt: string;
  digest: string;               // sha256 of this record without digest
}

export interface Incident {
  schema: 2;
  incidentId: string;
  trigger: "plant" | "audit" | "closing_audit" | "drill";
  unsound: boolean;             // true: a check that passed later failed
  sourceCandidateId: string;
  missing: CheckFamily[];       // every family that exposes the flaw
  added: CheckFamily | null;    // the cheapest one, now required. null when unsound
  held: string[];
  kept: { candidateId: string; why: string }[];
  outcomes: Record<string, "restored" | "faulty" | "unresolved">;
}

export interface GateResult {
  schema: 2;
  candidateId: string;
  headCommit: string;
  prNumber: number;
  status: "passed" | "failed" | "pending" | "unavailable";
  analysedCommit: string | null;
  analysisDate: string | null;
  findings: { rule: string; file: string; line: number | null; message: string; explanation: string }[];
}

export interface ReportFact {
  factId: string;
  label: string;
  value: number | string;
  unit: string | null;
  allowedClaims: ClaimType[];
  sourceSeq: number[];          // event numbers in log.jsonl
}
```

<!-- example: LockedVerdict -->
```json
{
  "schema": 2,
  "candidateId": "c_52aa10c3d4e5f607",
  "headCommit": "52aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
  "verdict": "bent",
  "reason": "all_required_passed",
  "policyVersion": 1,
  "coverageRefs": ["obs_38", "obs_39"],
  "inspector": "accept",
  "claims": ["structural", "conditional"],
  "lockedAt": "2026-12-22T21:20:11Z",
  "digest": "sha256:0f"
}
```

<!-- example: Incident -->
```json
{
  "schema": 2,
  "incidentId": "i_07",
  "trigger": "plant",
  "unsound": false,
  "sourceCandidateId": "c_q7",
  "missing": [{"world": "awkward", "size": 1, "special": "ties"}],
  "added": {"world": "awkward", "size": 1, "special": "ties"},
  "held": ["c_r1", "c_r3"],
  "kept": [{"candidateId": "c_r2", "why": "awkward/1/ties passed on every request"}],
  "outcomes": {"c_r1": "restored", "c_r3": "faulty"}
}
```

## The verdict rule

`decideVerdict(coverage, requiredFamilies, inspector, brief)` is a pure function. First match wins.

| # | Condition | Verdict | Reason |
|---|---|---|---|
| 1 | Any check failed with `answer_changed`, `stale_answer`, `suite_failed` or `suite_skips_rose` | `changed_the_answer` | same name |
| 2 | Any check failed with `writes_slower` | `moved_the_pain` | `writes_slower` |
| 3 | Any check failed with `over_budget` | `faster_not_fixed` | `no_improvement` if head is not faster than base in that check, else `over_budget` |
| 4 | A required family is `not_run` or absent for any of the candidate's requests | `not_assessed` | `check_not_run` |
| 5 | No check shows `base.ms > budgetMs` | `not_assessed` | `not_reproduced` |
| 6 | The brief says the fix changes the product | `needs_a_person` | `product_decision` |
| 7 | The Inspector refused | `needs_a_person` | `inspector_refused` |
| 8 | Otherwise | `bent` | `all_required_passed` |

- Rows 1 to 3 use **every** check that ran, including probes.
- "Required for a request": ordinary families and read specials apply to each read request in the candidate. `suite` applies once with `*`. `write_cost` applies to each affected write, or is `not_relevant`.
- The Inspector is asked only when rows 1 to 6 do not match, so it can never overrule a failure.

## Night policy, version 1

| Family | Why it is always run |
|---|---|
| `popular_few/100/base`, `popular_few/200/base` | Hot spots at the target and beyond |
| `whale/100/base`, `whale/200/base` | The biggest customer |
| `wide/100/base`, `wide/200/base` | Many small customers |
| `profile/100/base`, `profile/200/base` | Only when a real profile exists (Grade A or B) |
| `awkward/1/base` | Odd data in general |
| `wide/100/write_cost` | Writes |
| `seed/1/suite` | The app's own tests |

**Deliberately not run every time,** and therefore the known blind spots: `ties`, `blanks`, `empty`, `duplicates`, `long_text`, `stale_answer`, every size 10, and the `even` world. The Inspector may add any of them. The plants measure what that choice costs.

`even` is measured for comparison only. It never satisfies a requirement.

**Cost order** (cheapest first, used when an incident must pick one family): size ascending, then `seed`, `awkward`, `even`, `wide`, `popular_few`, `profile`, `whale`, then special in the order listed under [Specials](#specials).
