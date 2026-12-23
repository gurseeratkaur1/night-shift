import { describe, expect, test } from "vitest";
import { childCounts, missingCounts, placeCounts, shapeOf, worstGap, type ShapeRequest } from "../src/shape.ts";
import { randomFrom, saltFrom, shuffle } from "../src/random.ts";

const request: ShapeRequest = {
  world: "even", special: null, parents: 1000, children: 50_000, atRoot: true, cap: Infinity, maxLimit: 100,
};
const sum = (counts: number[]): number => counts.reduce((total, count) => total + count, 0);

describe("children per parent", () => {
  test.each([
    { world: "even" }, { world: "whale" }, { world: "popular_few" }, { world: "wide" }, { world: "awkward" },
    { world: "awkward", special: "ties" }, { world: "awkward", special: "empty" }, { world: "awkward", special: "duplicates" },
    { world: "profile" }, { world: "whale", atRoot: false }, { world: "popular_few", atRoot: false },
    { world: "awkward", special: "empty", atRoot: false }, { world: "awkward", special: "ties", atRoot: false },
  ] as Partial<ShapeRequest>[])("$world $special at root $atRoot shares out every child", (part) => {
    for (const [parents, children] of [[1000, 50_000], [1, 200], [2, 200], [7, 201], [5000, 5000]] as const) {
      const counts = childCounts({ ...request, ...part, parents, children });
      expect(counts).toHaveLength(parents);
      expect(sum(counts)).toBe(children);
      expect(Math.min(...counts)).toBeGreaterThanOrEqual(0);
      expect(counts).toEqual([...counts].sort((a, b) => b - a));
    }
  });

  test("even gives everyone the same", () => {
    expect(new Set(childCounts(request))).toEqual(new Set([50]));
  });

  test("the whale owns a fifth, and the rest are mildly uneven", () => {
    const [whale, second, ...rest] = childCounts({ ...request, world: "whale" });
    expect(whale).toBe(10_000);
    expect(second! / rest.at(-1)!).toBeLessThan(4);
  });

  test("a popular few follow Zipf's law", () => {
    const counts = childCounts({ ...request, world: "popular_few" });
    expect(counts[0]! / counts[9]!).toBeCloseTo(10 ** 1.1, 1);
    expect(sum(counts.slice(0, 100)) / 50_000).toBeGreaterThan(0.6);
  });

  test("below the root, the most popular one has a ceiling", () => {
    const [first] = childCounts({ ...request, world: "popular_few", atRoot: false, parents: 50_000 });
    expect(first).toBeGreaterThan(200);
    expect(first).toBeLessThanOrEqual(Math.ceil(Math.sqrt(50_000)));
  });

  test("ties give one customer more rows than the largest limit", () => {
    const [test_, ...rest] = childCounts({ ...request, world: "awkward", special: "ties", children: 5000, maxLimit: 2000 });
    expect(test_).toBe(2400);
    expect(rest[0]! - rest.at(-1)!).toBeLessThanOrEqual(1);
    expect(() => childCounts({ ...request, world: "awkward", special: "ties", children: 2000, maxLimit: 2000 }))
      .toThrow("too few for a LIMIT of 2000");
  });

  test("only the empty variant has parents without children", () => {
    const awkward = { ...request, world: "awkward" as const };
    expect(childCounts(awkward).at(-1)).toBeGreaterThan(0);
    expect(childCounts({ ...awkward, special: "duplicates" }).at(-1)).toBeGreaterThan(1);
    expect(childCounts({ ...awkward, special: "empty" }).filter((count) => count > 0)).toHaveLength(3);
  });

  test("a profile keeps its percentiles and its largest parent", () => {
    const profile = {
      table: "orders", columns: ["customer_id"], parentTable: "customers",
      parentsWithChildren: 5000, p50: 8, p90: 40, p99: 200, largest: 9000, topShare: 0.12,
    };
    const shape = shapeOf(childCounts({ ...request, world: "profile", parents: 10_000, profile }), null);
    expect(shape.topShare).toBe(0.12);
    expect(shape.p50 / 8).toBeCloseTo(1, 0);
    expect(Math.abs(shape.p90 - 40)).toBeLessThanOrEqual(4);
    expect(Math.abs(shape.p99 - 200)).toBeLessThanOrEqual(20);
    expect(shape.parentsWithChildren).toBeLessThan(10_000);
  });

  test("a unique key's limit holds", () => {
    const counts = childCounts({ ...request, world: "whale", cap: 60 });
    expect(counts[0]).toBe(60);
    expect(sum(counts)).toBe(50_000);
    expect(childCounts({ ...request, world: "whale", cap: 1 })).toEqual(new Array(1000).fill(1));
  });

  test("the seed world is never grown", () => {
    expect(() => childCounts({ ...request, world: "seed" })).toThrow("It is not grown");
  });
});

describe("who gets which count", () => {
  const counts = [90, 50, 30, 20, 10, 5, 4, 3, 2, 1];
  const placement = { special: null, existing: 3, test: 2, seed: 1, link: "orders" };

  test.each([
    ["whale", null, 90], ["popular_few", null, 50], ["wide", null, 5], ["awkward", "ties", 90], ["awkward", null, 5],
  ] as const)("in %s with %s, the test customer has %i", (world, special, count) => {
    const placed = placeCounts(counts, { ...placement, world, special });
    expect(placed[1]).toBe(count);
    expect([...placed].sort((a, b) => b - a)).toEqual(counts);
  });

  test("the app's test records are popular, but not the most popular", () => {
    const placed = placeCounts(counts, { ...placement, world: "popular_few" });
    expect([placed[0], placed[2]]).toEqual([30, 20]);
    expect(placeCounts(counts, { ...placement, world: "popular_few", test: null }).slice(0, 3)).toEqual([50, 30, 20]);
  });

  test("the seed decides, and nothing else", () => {
    const place = (seed: number) => placeCounts(counts, { ...placement, world: "wide", seed });
    expect(place(1)).toEqual(place(1));
    expect(place(1)).not.toEqual(place(2));
  });

  test("existing children count, and are never taken away", () => {
    expect(missingCounts([5, 5, 5], new Map([[1, 2]]), 13)).toEqual([3, 5, 5]);
    // Parent 1 already has too many, so the others get fewer.
    expect(missingCounts([5, 5, 5], new Map([[1, 9]]), 6)).toEqual([0, 3, 3]);
  });
});

describe("the shape match", () => {
  const counts = childCounts({ ...request, world: "whale" });

  test("describes counts by percentiles", () => {
    expect(shapeOf([0, 4, 1, 2, 3, 10], 6)).toEqual({
      children: 20, parentsWithChildren: 5, p50: 3, p90: 10, p99: 10, largest: 10, topShare: 0.5, testShare: 0.5,
    });
    expect(shapeOf([], null)).toMatchObject({ children: 0, largest: 0, topShare: 0, testShare: null });
  });

  test("is 0 for the same shape and large for another", () => {
    expect(worstGap(shapeOf(counts, 1), shapeOf([...counts], 1))).toBe(0);
    expect(worstGap(shapeOf(counts, 1), shapeOf(childCounts(request), 1))).toBeGreaterThan(0.9);
    // The same counts, but the giant is someone else.
    expect(worstGap(shapeOf(counts, 1), shapeOf(counts, 2))).toBeGreaterThan(0.9);
  });
});

test("random numbers come from the seed", () => {
  const draw = (...parts: (string | number)[]) => Array.from({ length: 5 }, randomFrom(...parts));
  expect(draw(1, "a")).toEqual(draw(1, "a"));
  expect(draw(1, "a")).not.toEqual(draw(2, "a"));
  expect(draw(1, "a").every((value) => value >= 0 && value < 1)).toBe(true);
  expect(saltFrom(1, "a")).toMatch(/^\d{1,19}$/);
  expect(BigInt(saltFrom(1, "a"))).toBeLessThan(2n ** 63n);
  expect(shuffle([1, 2, 3, 4], randomFrom(3)).sort()).toEqual([1, 2, 3, 4]);
});
