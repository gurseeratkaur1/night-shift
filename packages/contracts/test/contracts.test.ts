import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import * as contracts from "../src/index.ts";
import {
  type CheckResult, type Measurement, type Observation, type VerifyRequest,
  checkId, deriveStatus, familyKey, parseCheckId, parseFamily, parseObservation,
} from "../src/index.ts";

const samples = path.join(import.meta.dirname, "..", "samples");

function read(file: string): unknown {
  return JSON.parse(readFileSync(path.join(samples, file), "utf8"));
}

const request = contracts.VerifyRequest.parse(read("valid/VerifyRequest.json"));
const observation = contracts.Observation.parse(read("valid/Observation.json"));
// The example observation also reports the suite, which the example request does not ask for.
const requestWithSuite: VerifyRequest = {
  ...request,
  checks: [...request.checks, { world: "seed", size: 1, special: "suite", request: "*" }],
};

const limits = { budgetMs: 500, maxWriteRatio: 1.2 };

function measured(ms: number): Measurement {
  return {
    measurementId: "m_1", ms, rowsHandled: 1, queries: 1, pagesTouched: 1, tempFiles: 0,
    fingerprint: "sha256:aa",
  };
}

function check(changes: Partial<CheckResult> = {}): CheckResult {
  const result: CheckResult = {
    checkId: "", world: "whale", size: 100, special: null, request: "GET /a/b",
    status: "passed", reason: null, relevanceRule: null,
    base: measured(900), head: measured(5), sameAnswer: true,
    writeRatio: null, suite: null, evidence: null,
    ...changes,
  };
  return { ...result, checkId: checkId(result) };
}

function suite(failed: number, skipped: number): CheckResult {
  return check({
    world: "seed", size: 1, special: "suite", request: "*",
    base: null, head: null, sameAnswer: null,
    suite: { passed: 10, failed, skipped, baseSkipped: 3 },
  });
}

/** An observation of one check, and the request that asked for it. */
function parseOne(result: CheckResult): Observation {
  const { world, size, special } = result;
  return parseObservation(
    { ...observation, coverage: [result] },
    { ...request, checks: [{ world, size, special, request: result.request }] },
  );
}

describe("valid samples", () => {
  const schemas = {
    VerifyRequest: contracts.VerifyRequest,
    Observation: contracts.Observation,
    SealedAnswer: contracts.SealedAnswer,
    LockedVerdict: contracts.LockedVerdict,
    Incident: contracts.Incident,
  };

  test("every sample file has a schema here", () => {
    const files = readdirSync(path.join(samples, "valid")).map((file) => path.parse(file).name);
    expect(files.sort()).toEqual(Object.keys(schemas).sort());
  });

  test.each(Object.entries(schemas))("%s parses unchanged", (name, schema) => {
    const sample = read(`valid/${name}.json`);
    expect(schema.parse(sample)).toEqual(sample);
  });

  test("samples are the examples in docs/03-CONTRACTS.md", () => {
    const doc = readFileSync(
      path.join(import.meta.dirname, "../../../docs/03-CONTRACTS.md"), "utf8",
    );
    const examples = [...doc.matchAll(/<!-- example: (\w+) -->\s+```json\s+([^`]+)```/g)];
    expect(examples.map((match) => match[1]).sort()).toEqual(Object.keys(schemas).sort());
    for (const [, name, json] of examples) {
      expect(read(`valid/${name}.json`)).toEqual(JSON.parse(json ?? ""));
    }
  });

  test("the example observation answers its request", () => {
    expect(parseObservation(observation, requestWithSuite)).toEqual(observation);
  });
});

describe("invalid samples", () => {
  const defects = {
    "schema-1": "schema must be 2, found 1",
    "unknown-key": 'Unrecognized key: "isPlant"',
    "passed-over-budget": "status is passed, but its numbers give failed (over_budget)",
    "passed-without-base": 'status "passed" needs base, found null',
    "failed-without-reason": 'status "failed" needs a failed reason, found null',
    "not-relevant-without-rule": 'status "not_relevant" needs a relevanceRule, found null',
    "wrong-check-id": "checkId does not match its own fields",
    "duplicate-check": "duplicate check",
    "other-head": "headCommit is 77aa10c3d4e5f60718293a4b5c6d7e8f90a1b2c3",
    "unasked-check": "awkward/1/blanks/GET /reports/top-customers: was not in the request",
    "missing-check": "awkward/1/ties/GET /reports/top-customers: requested but missing",
  };

  test("every file in the rejection table is present", () => {
    const files = readdirSync(path.join(samples, "invalid")).map((file) => path.parse(file).name);
    expect(files.sort()).toEqual(Object.keys(defects).sort());
  });

  test.each(Object.entries(defects))("%s is refused for its one defect", (name, defect) => {
    let message = "";
    try {
      parseObservation(read(`invalid/${name}.json`), request);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(defect);
    expect(message.match(/^(✖|\w+ is |\S+ .*: )/gm)).toHaveLength(1);
  });
});

describe("check names", () => {
  test.each([
    ["whale/100/base", { world: "whale", size: 100, special: null }],
    ["awkward/1/ties", { world: "awkward", size: 1, special: "ties" }],
  ] as const)("%s", (key, family) => {
    expect(familyKey(family)).toBe(key);
    expect(parseFamily(key)).toEqual(family);
  });

  test("the request keeps its own slashes", () => {
    const id = "awkward/1/ties/GET /customers/:id/orders";
    const parsed = parseCheckId(id);
    expect(parsed).toEqual({
      world: "awkward", size: 1, special: "ties", request: "GET /customers/:id/orders",
    });
    expect(checkId(parsed)).toBe(id);
  });

  test.each([
    "", "whale", "whale/100", "shark/100/base", "whale/0/base", "whale/1.5/base",
    "whale/100/sharp", "whale/100/base/extra",
  ])("refuses family %j", (key) => {
    expect(() => parseFamily(key)).toThrow("Not a check family");
  });

  test.each(["whale/100/base", "whale/100/base/"])("refuses check ID %j", (id) => {
    expect(() => parseCheckId(id)).toThrow("Not a check ID");
  });
});

describe("deriveStatus", () => {
  const writes = { world: "wide", special: "write_cost" } as const;
  const stale = { world: "seed", size: 1, special: "stale_answer" } as const;

  test.each([
    ["within budget", check({ head: measured(500) }), "passed", null],
    ["over budget", check({ head: measured(501) }), "failed", "over_budget"],
    ["other answer, also slow", check({ sameAnswer: false, head: measured(900) }), "failed", "answer_changed"],
    ["old answer", check({ ...stale, sameAnswer: false }), "failed", "stale_answer"],
    ["writes within the ratio", check({ ...writes, writeRatio: 1.2, head: measured(900) }), "passed", null],
    ["slower writes", check({ ...writes, writeRatio: 1.21 }), "failed", "writes_slower"],
    ["suite passes", suite(0, 3), "passed", null],
    ["suite fails, and skips more", suite(1, 4), "failed", "suite_failed"],
    ["suite skips more", suite(0, 4), "failed", "suite_skips_rose"],
    [
      "crashed before it was measured",
      check({ status: "failed", reason: "answer_changed", head: null, sameAnswer: null }),
      "failed", "answer_changed",
    ],
    ["not run", check({ status: "not_run", reason: "tool_error" }), "not_run", "tool_error"],
    ["not relevant", check({ status: "not_relevant" }), "not_relevant", null],
  ])("%s", (_name, result, status, reason) => {
    expect(deriveStatus(result, limits)).toEqual({ status, reason });
  });

  test.each([
    ["base", check({ base: null })],
    ["head", check({ head: null })],
    ["sameAnswer", check({ sameAnswer: null })],
    ["writeRatio", check(writes)],
    ["suite", check({ special: "suite" })],
  ])("passed without %s is refused", (field, result) => {
    expect(() => deriveStatus(result, limits)).toThrow(`needs ${field}, found null`);
  });
});

describe("parseObservation", () => {
  test.each([
    ["passed with a reason", check({ reason: "over_budget" }), "must not have a reason"],
    ["failed with a not-run reason", check({ status: "failed", reason: "out_of_time" }), "needs a failed reason"],
    ["not run with a failed reason", check({ status: "not_run", reason: "over_budget" }), "needs a not-run reason"],
    ["passed with a rule", check({ relevanceRule: "no_ordering" }), "must not have a relevanceRule"],
    ["a write ratio on a read", check({ writeRatio: 1 }), "writeRatio is only for"],
    ["suite numbers on a read", check({ suite: suite(0, 3).suite }), "suite is only for"],
    ["a suite with timings", { ...suite(0, 3), base: measured(1) }, "must have base, head and sameAnswer null"],
  ])("refuses %s", (_name, result, defect) => {
    expect(() => parseOne(result)).toThrow(defect);
  });

  test("a reference answer is complete and may hold any check", () => {
    const reference: VerifyRequest = { ...request, op: "reference", checks: [] };
    const answer = { ...observation, complete: true };
    expect(parseObservation(answer, reference)).toEqual(answer);
    expect(() => parseObservation(observation, reference)).toThrow("complete is false");
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, undefined])("refuses %s as a number", (ms) => {
    const result = check({ head: { ...measured(1), ms: ms as number } });
    expect(() => parseOne(result)).toThrow("Invalid observation");
  });
});
