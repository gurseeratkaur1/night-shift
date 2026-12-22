import { randomFrom, shuffle } from "./random.ts";
import type { ForeignKeyShape, Special, World } from "./workspace.ts";

/** The specials that are their own variant of the awkward world. */
export const VARIANTS = ["ties", "blanks", "empty", "duplicates", "long_text"] as const satisfies Special[];
export type Variant = (typeof VARIANTS)[number];

/** A world is refused when one of its numbers is further than this from its target. Tuned once, then kept fixed. */
export const MAX_GAP = 0.15;

const WHALE_SHARE = 0.2;
const ZIPF = 1.1;
/** Fewer parents with children than a top-ten list shows, so that parents without any must appear in it. */
const PARENTS_LEFT_IN_EMPTY = 3;

export interface ShapeRequest {
  world: World;
  special: Variant | null;
  parents: number;
  /** All children together. */
  children: number;
  /** The parent is the root table, so its rows are the customers. */
  atRoot: boolean;
  /** The most children that a unique key allows for one parent. */
  cap: number;
  /** The largest LIMIT that the app's requests use. */
  maxLimit: number;
  /** What production looks like for this link, for the profile world. */
  profile?: ForeignKeyShape | undefined;
}

/** How many children each parent has, largest first. */
export function childCounts(request: ShapeRequest): number[] {
  const { parents, cap } = request;
  const children = Math.min(request.children, parents * cap);
  const counts = distribute({ ...request, children }).sort((a, b) => b - a);
  if ((counts[0] ?? 0) <= cap) return counts;

  let spare = 0;
  for (let rank = 0; rank < parents; rank++) {
    spare += Math.max(0, counts[rank]! - cap);
    counts[rank] = Math.min(cap, counts[rank]!);
  }
  for (let rank = 0; spare > 0; rank++) {
    const more = Math.min(spare, cap - counts[rank]!);
    counts[rank]! += more;
    spare -= more;
  }
  return counts;
}

function distribute(request: ShapeRequest): number[] {
  const { world, parents, children, atRoot, profile } = request;
  switch (world) {
    case "even":
      return apportion(children, parents, () => 1);
    case "whale": {
      if (!atRoot || parents === 1) return mild(children, parents);
      const whale = Math.round(children * WHALE_SHARE);
      return [whale, ...mild(children - whale, parents - 1)];
    }
    case "popular_few":
      // One order with a tenth of all items is not a shape that apps have, so links below the root have a ceiling.
      return zipf(children, parents, atRoot ? children : Math.ceil(Math.sqrt(children)));
    case "wide":
      return mild(children, parents);
    case "awkward":
      return awkward(request);
    case "profile":
      return profile === undefined ? mild(children, parents) : fromProfile(children, parents, profile);
    case "seed":
      throw new Error("The seed world is the database of the app's own tests. It is not grown");
  }
}

function awkward({ special, parents, children, atRoot, maxLimit }: ShapeRequest): number[] {
  if (special === "empty") {
    const some = atRoot ? Math.min(PARENTS_LEFT_IN_EMPTY, parents) : Math.ceil(parents / 2);
    return [...apportion(children, some, () => 1), ...new Array<number>(parents - some).fill(0)];
  }
  if (special === "ties") {
    if (!atRoot || parents === 1) return apportion(children, parents, () => 1);
    // More rows than any LIMIT returns, so that a cut-off falls inside a group of ties.
    const most = Math.max(Math.ceil(maxLimit * 1.2), Math.round(children * 0.4));
    if (most > children) throw new Error(`${children} rows are too few for a LIMIT of ${maxLimit} with ties`);
    return [most, ...apportion(children - most, parents - 1, () => 1)];
  }
  // Nobody is without children here: that is a special case of its own. Repeated values need a pair.
  const least = Math.min(special === "duplicates" ? 2 : 1, Math.floor(children / parents));
  return apportion(children - least * parents, parents, (rank) => (rank + 1) ** -0.5).map((count) => count + least);
}

/** The largest has about three times as many as the smallest. */
function mild(children: number, parents: number): number[] {
  return apportion(children, parents, (rank) => 1.5 - rank / parents);
}

function zipf(children: number, parents: number, ceiling: number): number[] {
  const weights = (shift: number) => (rank: number) => (rank + 1 + shift) ** -ZIPF;
  const largest = (shift: number): number => {
    let sum = 0;
    for (let rank = 0; rank < parents; rank++) sum += weights(shift)(rank);
    return children * weights(shift)(0) / sum;
  };
  if (largest(0) <= ceiling || ceiling * parents <= children) return apportion(children, parents, weights(0));
  let low = 0;
  let high = 1;
  while (largest(high) > ceiling && high < 2 ** 40) high *= 2;
  for (let step = 0; step < 30; step++) {
    const middle = (low + high) / 2;
    if (largest(middle) > ceiling) low = middle;
    else high = middle;
  }
  return apportion(children, parents, weights(high));
}

/** Follows the percentiles as straight lines between them. The largest parent keeps its share exactly. */
function fromProfile(children: number, parents: number, profile: ForeignKeyShape): number[] {
  const { p50, p90, p99 } = profile;
  const top = Math.max(1, Math.round(children * profile.topShare));
  const points = [[0, Math.min(1, p50)], [0.5, p50], [0.9, p90], [0.99, p99], [1, Math.min(p99 * 1.5, profile.largest)]];
  const at = (share: number): number => {
    const next = points.findIndex(([x]) => x! >= share);
    if (next <= 0) return points[0]![1]!;
    const [x0, y0] = points[next - 1]!;
    const [x1, y1] = points[next]!;
    return y0! + (y1! - y0!) * (share - x0!) / (x1! - x0!);
  };
  let mean = 0;
  for (let step = 0; step < 1000; step++) mean += at((step + 0.5) / 1000) / 1000;
  const others = Math.max(1, Math.min(parents - 1, Math.round((children - top) / Math.max(mean, 0.001))));
  if (parents === 1) return [children];
  const rest = apportion(children - top, others, (rank) => at(1 - (rank + 0.5) / others));
  return [top, ...rest, ...new Array<number>(parents - 1 - others).fill(0)];
}

/** Shares `total` out by weight. The parts always add up to `total`. */
function apportion(total: number, parts: number, weight: (rank: number) => number): number[] {
  let sum = 0;
  for (let rank = 0; rank < parts; rank++) sum += weight(rank);
  const counts = new Array<number>(parts);
  let passed = 0;
  let given = 0;
  for (let rank = 0; rank < parts; rank++) {
    passed += weight(rank);
    const upTo = rank === parts - 1 ? total : Math.round(total * passed / sum);
    counts[rank] = upTo - given;
    given = upTo;
  }
  return counts;
}

export interface Placement {
  world: World;
  special: Variant | null;
  /** Parents 1 to `existing` were created by the app's tests. */
  existing: number;
  /** The parent that the requests ask for, if it is one of the root's rows. */
  test: number | null;
  seed: number;
  link: string;
}

/** Decides which parent gets which count. Index 0 is parent 1. */
export function placeCounts(counts: number[], placement: Placement): number[] {
  const { world, special, existing, test } = placement;
  const testRank = test === null ? null : rankOfTest(world, special, counts.length);
  const tests = Array.from({ length: existing }, (_, index) => index + 1).filter((parent) => parent !== test);
  const popular = world === "popular_few" ? tests : [];
  const unlucky = special === "empty" ? tests : [];
  const fixed = new Set([...popular, ...unlucky, test]);
  const others = counts.map((_, index) => index + 1).filter((parent) => !fixed.has(parent));

  // In the empty variant the same few parents have everything. Otherwise links between their children would be blank.
  const link = special === "empty" ? "" : placement.link;
  const order = shuffle(others, randomFrom(placement.seed, "place", link));
  // The most popular one is never a test record, if there is another.
  order.splice(Math.min(1, order.length), 0, ...popular);
  order.push(...unlucky);
  if (test !== null) order.splice(testRank!, 0, test);

  const placed = new Array<number>(counts.length);
  order.forEach((parent, rank) => { placed[parent - 1] = counts[rank]!; });
  return placed;
}

function rankOfTest(world: World, special: Variant | null, parents: number): number {
  if (world === "whale" || world === "profile" || special === "ties" || special === "empty") return 0;
  if (world === "popular_few") return Math.min(1, parents - 1);
  return Math.floor(parents / 2);
}

/** How many rows to add for each parent, given the children that it already has. */
export function missingCounts(wanted: number[], have: ReadonlyMap<number, number>, rows: number): number[] {
  const missing = wanted.map((count, index) => Math.max(0, count - (have.get(index + 1) ?? 0)));
  let excess = missing.reduce((sum, count) => sum + count, 0) - rows;
  while (excess > 0) {
    for (let index = missing.length - 1; index >= 0 && excess > 0; index--) {
      if (missing[index]! === 0) continue;
      missing[index]! -= 1;
      excess -= 1;
    }
  }
  return missing;
}

/** What the shape match compares. Percentiles cover parents with children, as in the shape profile. */
export interface Shape {
  children: number;
  parentsWithChildren: number;
  p50: number;
  p90: number;
  p99: number;
  largest: number;
  topShare: number;
  /** The part of all children that belongs to the test customer. */
  testShare: number | null;
}

export function shapeOf(counts: number[], test: number | null): Shape {
  const sorted = Float64Array.from(counts.filter((count) => count > 0)).sort();
  const children = sorted.reduce((sum, count) => sum + count, 0);
  const percentile = (share: number): number => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? 0;
  const largest = sorted.at(-1) ?? 0;
  return {
    children, parentsWithChildren: sorted.length,
    p50: percentile(0.5), p90: percentile(0.9), p99: percentile(0.99), largest,
    topShare: children === 0 ? 0 : largest / children,
    testShare: test === null || children === 0 ? null : counts[test - 1]! / children,
  };
}

/** 0 when equal, 1 when nothing matches. It is the difference as a part of the larger number. */
export function worstGap(target: Shape, measured: Shape): number {
  let worst = 0;
  for (const key of Object.keys(target) as (keyof Shape)[]) {
    const a = target[key] ?? 0;
    const b = measured[key] ?? 0;
    if (a !== b) worst = Math.max(worst, Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b)));
  }
  return worst;
}
