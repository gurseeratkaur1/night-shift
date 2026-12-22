import { z } from "zod";
import { checkId, deriveStatus } from "./checks.ts";
import {
  Observation,
  type CheckReason, type CheckResult, type VerifyRequest,
} from "./messages.ts";

const FAILED_REASONS: ReadonlySet<CheckReason> = new Set<CheckReason>([
  "over_budget", "answer_changed", "writes_slower",
  "suite_failed", "suite_skips_rose", "stale_answer",
]);

/**
 * Reads an observation and checks it against the request it answers.
 * Throws an error that lists every defect.
 */
export function parseObservation(input: unknown, request: VerifyRequest): Observation {
  const parsed = Observation.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid observation:\n${z.prettifyError(parsed.error)}`);
  }
  const observation = parsed.data;
  const defects = [
    ...headerDefects(observation, request),
    ...observation.coverage.flatMap((check) =>
      checkDefects(check, request).map((defect) => `${check.checkId}: ${defect}`)),
    ...coverageDefects(observation, request),
  ];
  if (defects.length > 0) throw new Error(`Invalid observation:\n${defects.join("\n")}`);
  return observation;
}

function headerDefects(observation: Observation, request: VerifyRequest): string[] {
  const fields = ["candidateId", "baseCommit", "headCommit", "datasetVersion"] as const;
  const defects = fields
    .filter((field) => observation[field] !== request[field])
    .map((field) => `${field} is ${observation[field]}, but the request has ${request[field]}`);
  if (observation.complete !== (request.op === "reference")) {
    defects.push(`complete is ${observation.complete}, but the request's op is ${request.op}`);
  }
  return defects;
}

function checkDefects(check: CheckResult, request: VerifyRequest): string[] {
  const defects = fieldDefects(check);
  if (check.checkId !== checkId(check)) {
    defects.push(`checkId does not match its own fields, which give ${checkId(check)}`);
  }
  if (defects.length > 0) return defects;
  try {
    const derived = deriveStatus(check, request);
    if (derived.status !== check.status || derived.reason !== check.reason) {
      defects.push(
        `status is ${show(check)}, but its numbers give ${show(derived)}`,
      );
    }
  } catch (error) {
    defects.push((error as Error).message);
  }
  return defects;
}

/** The table "Status rules, checked on both sides", for the fields that depend on the status. */
function fieldDefects(check: CheckResult): string[] {
  const defects: string[] = [];
  const { status, reason, relevanceRule } = check;
  if (status === "passed" && reason !== null) {
    defects.push(`status "passed" must not have a reason, found ${reason}`);
  }
  if (status === "failed" && (reason === null || !FAILED_REASONS.has(reason))) {
    defects.push(`status "failed" needs a failed reason, found ${reason}`);
  }
  if (status === "not_run" && (reason === null || FAILED_REASONS.has(reason))) {
    defects.push(`status "not_run" needs a not-run reason, found ${reason}`);
  }
  if (status === "not_relevant" && relevanceRule === null) {
    defects.push(`status "not_relevant" needs a relevanceRule, found null`);
  }
  if (status !== "not_relevant" && relevanceRule !== null) {
    defects.push(`status "${status}" must not have a relevanceRule, found ${relevanceRule}`);
  }
  if (check.special !== "write_cost" && check.writeRatio !== null) {
    defects.push(`writeRatio is only for special "write_cost"`);
  }
  if (check.special !== "suite" && check.suite !== null) {
    defects.push(`suite is only for special "suite"`);
  }
  if (
    check.special === "suite" &&
    (check.base !== null || check.head !== null || check.sameAnswer !== null)
  ) {
    defects.push(`special "suite" must have base, head and sameAnswer null`);
  }
  return defects;
}

function coverageDefects(observation: Observation, request: VerifyRequest): string[] {
  const defects: string[] = [];
  const reported = new Set<string>();
  for (const check of observation.coverage) {
    if (reported.has(check.checkId)) defects.push(`${check.checkId}: duplicate check`);
    reported.add(check.checkId);
  }
  // A reference request sends no checks: it runs the whole catalogue.
  if (request.op === "reference") return defects;

  const asked = new Set(request.checks.map(checkId));
  for (const id of reported) {
    if (!asked.has(id)) defects.push(`${id}: was not in the request`);
  }
  for (const id of asked) {
    if (!reported.has(id)) defects.push(`${id}: requested but missing. Report it as not_run`);
  }
  return defects;
}

function show(result: { status: string; reason: string | null }): string {
  return result.reason === null ? result.status : `${result.status} (${result.reason})`;
}
