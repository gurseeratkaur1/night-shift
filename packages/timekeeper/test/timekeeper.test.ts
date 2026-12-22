import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  label, measurementId, MeasurementStore, median, PlanTotals, rowsHandled, takeLock, timedRuns, type Curve, type Saved,
} from "../src/index.ts";

let root: string;
beforeAll(async () => { root = await mkdtemp(path.join(os.tmpdir(), "gp-time-")); });
afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("rows handled", () => {
  const scan = {
    "Node Type": "Seq Scan", "Actual Rows": 0.33, "Actual Loops": 3, "Rows Removed by Filter": 10,
    "Shared Hit Blocks": 5, "Shared Read Blocks": 2, "Temp Written Blocks": 1,
  };
  const join = {
    "Node Type": "Nested Loop", "Actual Rows": 2, "Actual Loops": 1, "Rows Removed by Join Filter": 7, "Rows Removed by Index Recheck": 1,
    "Shared Hit Blocks": 6, "Shared Read Blocks": 2, "Temp Written Blocks": 4, Plans: [scan, { "Actual Rows": 5, "Actual Loops": 0 }],
  };

  test("adds every node, with what it threw away, times its loops", () => {
    expect(rowsHandled(scan)).toBeCloseTo(30.99);
    expect(rowsHandled(join)).toBeCloseTo(40.99);
    expect(() => rowsHandled({ "Actual Rows": "many" })).toThrow("no number for Actual Rows");
  });

  test("rounds only the total, and takes blocks from the top node", () => {
    const totals = new PlanTotals();
    totals.add({ "Query Text": "a", Plan: scan });
    totals.add({ "Query Text": "b", Plan: join });
    totals.add({ "Query Text": "a", Plan: { ...scan, "Actual Rows": 1 } });
    expect(totals.counts).toEqual({ rowsHandled: 105, queries: 3, pagesTouched: 22, tempFiles: 6 });
    expect(totals.statements.map(({ text, times }) => [text, times])).toEqual([["a", 2], ["b", 1]]);
    expect(totals.statements[0]!.plan).toMatchObject({ "Actual Rows": 1 });
  });

  test("counts all statements, but keeps the plans of the first fifty", () => {
    const totals = new PlanTotals();
    for (let n = 0; n < 80; n++) totals.add({ "Query Text": `q${n}`, Plan: { "Actual Rows": 1, "Actual Loops": 1 } });
    expect(totals.counts).toMatchObject({ queries: 80, rowsHandled: 80 });
    expect(totals.statements).toHaveLength(50);
  });
});

describe("timed runs", () => {
  const run = async (times: (n: number) => number, budget: number): Promise<number[]> => {
    const seen: number[] = [];
    const runs = await timedRuns((n) => { seen.push(n); return Promise.resolve(times(n)); }, budget);
    expect(seen).toEqual(seen.map((_, index) => index));
    return runs;
  };

  test("leave out the warm-up", async () => {
    expect(await run((n) => (n === 0 ? 900 : n), 500)).toEqual([1, 2, 3, 4, 5]);
  });

  test("go on for longer near the budget, on both sides", async () => {
    expect(await run(() => 410, 500)).toHaveLength(15);
    expect(await run(() => 590, 500)).toHaveLength(15);
    expect(await run(() => 390, 500)).toHaveLength(5);
    expect(await run(() => 610, 500)).toHaveLength(5);
  });

  test("are one long run for a very slow request", async () => {
    expect(await run(() => 20_000, 500)).toEqual([20_000]);
  });

  test("have a median", () => {
    expect(median([9, 1, 5])).toBe(5);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe("labels", () => {
  /** Points at 10, 100 and 200, each as [ms, rows, queries]. */
  type Points = [number, number, number][];
  const FLAT: Points = [[1, 50, 1], [1, 50, 1], [1, 50, 1]];
  const ROWS: Points = [[50, 50_000, 1], [400, 500_000, 1], [900, 1_000_000, 1]];
  const QUERIES: Points = [[50, 100, 11], [600, 1000, 101], [900, 2000, 201]];
  const curve = (shapes: Partial<Record<"popular_few" | "whale" | "wide" | "even", Points>>, missing: Curve["missing"] = []): Curve => ({
    budgetMs: 500, required: ["popular_few", "whale", "wide"], missing,
    points: Object.entries({ popular_few: FLAT, whale: FLAT, wide: FLAT, even: FLAT, ...shapes }).flatMap(([world, points]) =>
      points.map(([ms, rows, queries], index) =>
        ({ world: world as "whale", size: [10, 100, 200][index]!, ms, rowsHandled: rows, queries }))),
  });

  test("a request climbs by rows or by queries", () => {
    expect(label(curve({ whale: ROWS, wide: QUERIES }))).toMatchObject({
      label: "climbs", worldsAffected: ["whale", "wide"], worldsTested: ["popular_few", "whale", "wide", "even"],
    });
  });

  test("one world alone is a warning", () => {
    expect(label(curve({ whale: ROWS })).why).toContain("Only whale shows it, so this is a warning");
    expect(label(curve({ whale: ROWS })).why).toContain("rows handled went from 50000 to 1000000");
  });

  test("a climb within budget is left alone, and said", () => {
    const cheap: Points = [[1, 5_000, 1], [10, 50_000, 1], [20, 100_000, 1]];
    expect(label(curve({ whale: cheap }))).toMatchObject({ label: "leave_it_alone", worldsAffected: [] });
    expect(label(curve({ whale: cheap })).why).toContain("climbs in whale, but it stays within 500 ms");
  });

  test("few rows, or the same number of queries, are no climb", () => {
    const small: Points = [[1, 10, 1], [600, 10_000, 1], [600, 10_000, 1]];
    expect(label(curve({ wide: small }))).toMatchObject({ label: "leave_it_alone" });
    expect(label(curve({ wide: small })).why).toContain("over budget in wide without climbing");
    expect(label(curve({ wide: [[1, 5, 0], [600, 5, 0], [600, 5, 0]] })).label).toBe("leave_it_alone");
  });

  test("even alone neither clears nor convicts a request", () => {
    expect(label(curve({ popular_few: [], whale: [], wide: [] }))).toMatchObject({ label: "not_assessed", worldsTested: ["even"] });
    const found = label(curve({ even: ROWS }));
    expect(found).toMatchObject({ label: "leave_it_alone", worldsAffected: ["even"] });
    expect(found.why).toContain("only in even, which is not a required world");
  });

  test("a gap is named, unless another world already proves the climb", () => {
    const missing = [{ world: "wide" as const, size: 200, why: "it did not answer in 180000 ms" }];
    const cut = ROWS.slice(0, 1);
    expect(label(curve({ wide: FLAT.slice(0, 2) }, missing))).toMatchObject({
      label: "not_assessed", why: "Not measured. wide at size 200: it did not answer in 180000 ms.",
    });
    expect(label(curve({ whale: ROWS, wide: cut })).label).toBe("climbs");
    expect(label(curve({ wide: QUERIES.slice(0, 2) })).label).toBe("climbs");
  });
});

describe("the store", () => {
  const thing = {
    commit: "c", request: "GET /", world: "whale" as const, size: 100, special: null, datasetVersion: "d", settingsHash: "s",
  };

  test("gives another ID when anything differs", () => {
    const ids = [
      thing, { ...thing, commit: "x" }, { ...thing, size: 10 }, { ...thing, special: "ties" as const }, { ...thing, settingsHash: "x" },
      { ...thing, datasetVersion: "x" }, { ...thing, request: "x" }, { ...thing, world: "wide" as const },
    ].map(measurementId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(measurementId({ ...thing })).toBe(ids[0]);
    expect(ids[0]).toMatch(/^m_[0-9a-f]{16}$/);
  });

  test("returns what was saved, and leaves no half files", async () => {
    const folder = path.join(root, "store");
    const store = new MeasurementStore(folder);
    expect(await store.saved("m_1")).toBeUndefined();
    const counted = { rowsHandled: 1, queries: 1, pagesTouched: 1, tempFiles: 0, status: 200, fingerprint: "sha256:a", background: [] };
    await store.saveCounted("m_1", counted, '{"status":200,"body":"é"}', []);
    expect(await store.counted("m_1")).toEqual(counted);
    expect(await store.answer("m_1")).toEqual({ status: 200, body: "é" });
    expect(JSON.parse(await readFile(store.plansFile("m_1"), "utf8"))).toEqual([]);
    const saved: Saved = { measurement: null, status: null, problem: "slow", runs: [], background: [] };
    await store.save("m_1", saved);
    expect(await store.saved("m_1")).toEqual(saved);
    expect((await readdir(folder, { recursive: true })).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  test("does not hide a damaged file", async () => {
    const folder = path.join(root, "damaged");
    await mkdir(path.join(folder, "measurements"), { recursive: true });
    await writeFile(path.join(folder, "measurements", "m_1.json"), "{");
    await expect(new MeasurementStore(folder).saved("m_1")).rejects.toThrow(SyntaxError);
  });
});

describe("the lock", () => {
  test("lets one holder in at a time", async () => {
    const file = path.join(root, "a", ".lock");
    const release = await takeLock(file);
    const lines: string[] = [];
    let taken = false;
    const second = takeLock(file, { log: (line) => lines.push(line) }).then((free) => { taken = true; return free; });
    await expect(takeLock(file, { signal: AbortSignal.timeout(400) })).rejects.toThrow();
    expect(taken).toBe(false);
    expect(lines).toHaveLength(1);
    await release();
    await (await second)();
    await expect(readFile(file)).rejects.toThrow("ENOENT");
  });

  test("is taken over from a dead process", async () => {
    const file = path.join(root, "dead.lock");
    await writeFile(file, JSON.stringify({ pid: 2 ** 30, token: "x" }));
    await (await takeLock(file))();
  });

  test("is taken over when its process ID now belongs to another program", async () => {
    const file = path.join(root, "old.lock");
    await writeFile(file, JSON.stringify({ pid: process.pid, token: "x" }));
    const old = new Date(Date.now() - 10 * 60_000);
    await utimes(file, old, old);
    const release = await takeLock(file);
    await writeFile(file, "someone else");
    await release(); // It is no longer ours, so it stays.
    expect(await readFile(file, "utf8")).toBe("someone else");
  });
});
