// Implements docs/03-CONTRACTS.md. Names, fields and order follow that file.
// Each name is both a strict zod schema and the type it describes.
import { z } from "zod";

const count = z.int().nonnegative();
const amount = z.number().nonnegative();

// Types

export const World = z.enum([
  "profile", "popular_few", "whale", "wide", "awkward", "even", "seed",
]);
export type World = z.infer<typeof World>;

export const Special = z.enum([
  "ties", "blanks", "empty", "duplicates", "long_text",
  "write_cost", "stale_answer", "suite",
]);
export type Special = z.infer<typeof Special>;

export const Producer = z.strictObject({
  name: z.string(),
  version: z.string(),
  simulation: z.boolean(),
});
export type Producer = z.infer<typeof Producer>;

const schemaVersion = z.literal(2, {
  error: (issue) => `schema must be 2, found ${JSON.stringify(issue.input)}`,
});

export const Header = z.strictObject({ schema: schemaVersion, producer: Producer });
export type Header = z.infer<typeof Header>;

export const CheckFamily = z.strictObject({
  world: World,
  size: z.int().positive(),
  special: Special.nullable(),
});
export type CheckFamily = z.infer<typeof CheckFamily>;

export const Check = CheckFamily.extend({ request: z.string() });
export type Check = z.infer<typeof Check>;

export const CheckStatus = z.enum(["passed", "failed", "not_run", "not_relevant"]);
export type CheckStatus = z.infer<typeof CheckStatus>;

export const CheckReason = z.enum([
  // with status "failed"
  "over_budget", "answer_changed", "writes_slower",
  "suite_failed", "suite_skips_rose", "stale_answer",
  // with status "not_run"
  "out_of_time", "world_unavailable", "table_not_grown", "tool_error",
]);
export type CheckReason = z.infer<typeof CheckReason>;

export const RelevanceRule = z.enum([
  "no_ordering", "no_nullable_column", "no_collection_output",
  "no_text_output", "no_affected_write", "no_shared_state",
]);
export type RelevanceRule = z.infer<typeof RelevanceRule>;

export const Measurement = z.strictObject({
  measurementId: z.string(),
  ms: amount,
  rowsHandled: count,
  queries: count,
  pagesTouched: count,
  tempFiles: count,
  fingerprint: z.string(),
});
export type Measurement = z.infer<typeof Measurement>;

export const SuiteResult = z.strictObject({
  passed: count,
  failed: count,
  skipped: count,
  baseSkipped: count,
});
export type SuiteResult = z.infer<typeof SuiteResult>;

export const CheckResult = Check.extend({
  checkId: z.string(),
  status: CheckStatus,
  reason: CheckReason.nullable(),
  relevanceRule: RelevanceRule.nullable(),
  base: Measurement.nullable(),
  head: Measurement.nullable(),
  sameAnswer: z.boolean().nullable(),
  writeRatio: amount.nullable(),
  suite: SuiteResult.nullable(),
  evidence: z.string().nullable(),
});
export type CheckResult = z.infer<typeof CheckResult>;

// Messages: Yuvraj sends, teammate answers

export const Grade = z.enum(["A", "B", "C"]);
export type Grade = z.infer<typeof Grade>;

export const PrepareRequest = Header.extend({
  op: z.literal("prepare"),
  repoPath: z.string(),
  baseCommit: z.string(),
  scales: z.array(z.int().positive()),
  worlds: z.array(World),
});
export type PrepareRequest = z.infer<typeof PrepareRequest>;

export const WorldInfo = z.strictObject({
  worldId: z.string(),
  shape: World,
  scale: z.int().positive(),
  seed: z.int(),
  template: z.string(),
  shapeMatch: z.strictObject({ status: z.enum(["pass", "fail"]), worstGap: z.number() }),
  notGrown: z.array(z.string()),
  assumptions: z.array(z.string()),
  checkSql: z.string().nullable(),
});
export type WorldInfo = z.infer<typeof WorldInfo>;

export const RequestInfo = z.strictObject({
  request: z.string(),
  kind: z.enum(["read", "write"]),
  ordered: z.boolean(),
});
export type RequestInfo = z.infer<typeof RequestInfo>;

export const NightInputs = Header.extend({
  baseCommit: z.string(),
  datasetVersion: z.string(),
  settingsHash: z.string(),
  grade: Grade,
  growthPerMonth: z.number().nullable(),
  requests: z.array(RequestInfo),
  skippedRequests: z.array(z.strictObject({ request: z.string(), why: z.string() })),
  worlds: z.array(WorldInfo),
});
export type NightInputs = z.infer<typeof NightInputs>;

export const RankRequest = Header.extend({
  op: z.literal("rank"),
  repoPath: z.string(),
  baseCommit: z.string(),
  datasetVersion: z.string(),
  requests: z.array(z.string()),
  budgetMs: amount,
});
export type RankRequest = z.infer<typeof RankRequest>;

export const CurvePoint = z.strictObject({
  world: World,
  size: z.int().positive(),
  ms: amount,
  rowsHandled: count,
  queries: count,
});
export type CurvePoint = z.infer<typeof CurvePoint>;

export const Finding = z.strictObject({
  findingId: z.string(),
  request: z.string(),
  label: z.enum(["climbs", "leave_it_alone", "not_assessed"]),
  why: z.string(),
  worldsAffected: z.array(World),
  worldsTested: z.array(World),
  curve: z.array(CurvePoint),
  planRefs: z.array(z.string()),
});
export type Finding = z.infer<typeof Finding>;

export const RankResult = Header.extend({
  datasetVersion: z.string(),
  findings: z.array(Finding),
});
export type RankResult = z.infer<typeof RankResult>;

export const VerifyRequest = Header.extend({
  op: z.enum(["verify", "reference"]),
  candidateId: z.string(),
  repoPath: z.string(),
  baseCommit: z.string(),
  headCommit: z.string(),
  datasetVersion: z.string(),
  requests: z.array(z.string()),
  checks: z.array(Check),
  budgetMs: amount,
  maxWriteRatio: amount,
});
export type VerifyRequest = z.infer<typeof VerifyRequest>;

export const Verdict = z.enum([
  "bent", "faster_not_fixed", "changed_the_answer",
  "moved_the_pain", "needs_a_person", "not_assessed",
]);
export type Verdict = z.infer<typeof Verdict>;

export const Observation = Header.extend({
  observationId: z.string(),
  candidateId: z.string(),
  baseCommit: z.string(),
  headCommit: z.string(),
  datasetVersion: z.string(),
  complete: z.boolean(),
  coverage: z.array(CheckResult),
  suggestedVerdict: Verdict,
});
export type Observation = z.infer<typeof Observation>;

// Plants

export const ForgeRequest = Header.extend({
  op: z.literal("forge"),
  repoPath: z.string(),
  baseCommit: z.string(),
  sourceHeadCommit: z.string(),
  requests: z.array(z.string()),
  allowedFiles: z.array(z.string()),
  seed: z.int(),
});
export type ForgeRequest = z.infer<typeof ForgeRequest>;

export const PlantEnvelope = Header.extend({
  envelopeId: z.string(),
  baseCommit: z.string(),
  patch: z.string(),
  requests: z.array(z.string()),
  allowedFiles: z.array(z.string()),
  sealDigest: z.string(),
});
export type PlantEnvelope = z.infer<typeof PlantEnvelope>;

export const SealedAnswer = z.strictObject({
  schema: schemaVersion,
  envelopeId: z.string(),
  nonce: z.string(),
  kind: z.enum(["fake", "good"]),
  recipe: z.string(),
  exposedBy: z.array(CheckFamily),
  referenceObservationId: z.string(),
});
export type SealedAnswer = z.infer<typeof SealedAnswer>;

// Yuvraj's records

export const Brief = Header.extend({
  causeId: z.string(),
  title: z.string(),
  requests: z.array(z.string()),
  cause: z.string(),
  allowedFiles: z.array(z.string()),
  allowedNewFiles: z.array(z.string()),
  mustStayTrue: z.array(z.string()),
  evidenceRefs: z.array(z.string()),
  repairKind: z.enum(["code", "index"]),
  needsPerson: z.string().nullable(),
});
export type Brief = z.infer<typeof Brief>;

export const InspectorDecision = Header.extend({
  candidateId: z.string(),
  decision: z.enum(["accept", "add_checks", "refuse"]),
  addChecks: z.array(CheckFamily),
  reason: z.string(),
});
export type InspectorDecision = z.infer<typeof InspectorDecision>;

export const VerdictReason = z.enum([
  "all_required_passed", "over_budget", "no_improvement", "answer_changed",
  "stale_answer", "suite_failed", "suite_skips_rose", "writes_slower",
  "check_not_run", "not_reproduced", "inspector_refused", "product_decision",
]);
export type VerdictReason = z.infer<typeof VerdictReason>;

export const ClaimType = z.enum(["structural", "conditional", "forecast"]);
export type ClaimType = z.infer<typeof ClaimType>;

export const LockedVerdict = z.strictObject({
  schema: schemaVersion,
  candidateId: z.string(),
  headCommit: z.string(),
  verdict: Verdict,
  reason: VerdictReason,
  policyVersion: z.int(),
  coverageRefs: z.array(z.string()),
  inspector: z.enum(["accept", "add_checks", "refuse", "not_asked"]),
  claims: z.array(ClaimType),
  lockedAt: z.string(),
  digest: z.string(),
});
export type LockedVerdict = z.infer<typeof LockedVerdict>;

export const Incident = z.strictObject({
  schema: schemaVersion,
  incidentId: z.string(),
  trigger: z.enum(["plant", "audit", "closing_audit", "drill"]),
  unsound: z.boolean(),
  sourceCandidateId: z.string(),
  missing: z.array(CheckFamily),
  added: CheckFamily.nullable(),
  held: z.array(z.string()),
  kept: z.array(z.strictObject({ candidateId: z.string(), why: z.string() })),
  outcomes: z.record(z.string(), z.enum(["restored", "faulty", "unresolved"])),
});
export type Incident = z.infer<typeof Incident>;

export const GateResult = z.strictObject({
  schema: schemaVersion,
  candidateId: z.string(),
  headCommit: z.string(),
  prNumber: z.int(),
  status: z.enum(["passed", "failed", "pending", "unavailable"]),
  analysedCommit: z.string().nullable(),
  analysisDate: z.string().nullable(),
  findings: z.array(z.strictObject({
    rule: z.string(),
    file: z.string(),
    line: z.int().nullable(),
    message: z.string(),
    explanation: z.string(),
  })),
});
export type GateResult = z.infer<typeof GateResult>;

export const ReportFact = z.strictObject({
  factId: z.string(),
  label: z.string(),
  value: z.union([z.number(), z.string()]),
  unit: z.string().nullable(),
  allowedClaims: z.array(ClaimType),
  sourceSeq: z.array(z.int()),
});
export type ReportFact = z.infer<typeof ReportFact>;
