import {
  Special, World,
  type Check, type CheckFamily, type CheckReason, type CheckResult, type CheckStatus,
  type VerifyRequest,
} from "./messages.ts";

/** `awkward/1/ties`, or `whale/100/base` when there is no special. */
export function familyKey(family: CheckFamily): string {
  return `${family.world}/${family.size}/${family.special ?? "base"}`;
}

export function parseFamily(key: string): CheckFamily {
  const [world, size, special, ...rest] = key.split("/");
  const parsedWorld = World.safeParse(world);
  const parsedSpecial = special === "base" ? null : Special.safeParse(special).data;
  if (
    !parsedWorld.success || parsedSpecial === undefined || rest.length > 0 ||
    size === undefined || !/^[1-9]\d*$/.test(size)
  ) {
    throw new Error(`Not a check family: ${JSON.stringify(key)}. Expected world/size/special`);
  }
  return { world: parsedWorld.data, size: Number(size), special: parsedSpecial };
}

export function checkId(check: Check): string {
  return `${familyKey(check)}/${check.request}`;
}

/** Splits on the first three slashes only. The request keeps its own slashes. */
export function parseCheckId(id: string): Check {
  const parts = id.split("/");
  const request = parts.slice(3).join("/");
  if (request === "") {
    throw new Error(`Not a check ID: ${JSON.stringify(id)}. Expected world/size/special/request`);
  }
  return { ...parseFamily(parts.slice(0, 3).join("/")), request };
}

/**
 * The status and reason that a check's own numbers support.
 *
 * `not_run` and `not_relevant` cannot be recomputed from numbers, so they are returned as reported.
 * So is a `failed` check that has no complete measurement, for example when the repaired app crashed.
 * Throws when a check claims `passed` without the numbers to support it.
 */
export function deriveStatus(
  check: CheckResult,
  limits: Pick<VerifyRequest, "budgetMs" | "maxWriteRatio">,
): { status: CheckStatus; reason: CheckReason | null } {
  const reported = { status: check.status, reason: check.reason };
  if (check.status === "not_run" || check.status === "not_relevant") return reported;

  if (check.special === "suite") {
    if (check.suite === null) return unsupported(check, "suite");
    if (check.suite.failed > 0) return failed("suite_failed");
    if (check.suite.skipped > check.suite.baseSkipped) return failed("suite_skips_rose");
    return { status: "passed", reason: null };
  }

  if (check.sameAnswer === false) {
    // The message has one flag for "differs from the original" and "second answer was old".
    // Only a stale_answer check can report the latter.
    const stale = check.special === "stale_answer" && check.reason !== "answer_changed";
    return failed(stale ? "stale_answer" : "answer_changed");
  }
  if (check.base === null) return unsupported(check, "base");
  if (check.head === null) return unsupported(check, "head");
  if (check.sameAnswer === null) return unsupported(check, "sameAnswer");

  if (check.special === "write_cost") {
    if (check.writeRatio === null) return unsupported(check, "writeRatio");
    if (check.writeRatio > limits.maxWriteRatio) return failed("writes_slower");
  } else if (check.head.ms > limits.budgetMs) {
    return failed("over_budget");
  }
  return { status: "passed", reason: null };
}

function failed(reason: CheckReason): { status: CheckStatus; reason: CheckReason } {
  return { status: "failed", reason };
}

function unsupported(
  check: CheckResult,
  field: string,
): { status: CheckStatus; reason: CheckReason | null } {
  if (check.status === "failed") return { status: check.status, reason: check.reason };
  throw new Error(`status "passed" needs ${field}, found null`);
}
