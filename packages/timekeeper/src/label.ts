import type { CurvePoint, Finding, World } from "./workspace.ts";

/** The label is decided here and never at small sizes, where every problem still looks harmless. */
const FROM = 10;
const TARGET = 100;
const BEYOND = 200;
const MIN_ROWS = 10_000;

/** `even` is measured to compare. It can never clear a request. */
export const REQUIRED_SHAPES: readonly World[] = ["popular_few", "whale", "wide", "profile"];

export interface Missing {
  world: World;
  size: number;
  why: string;
}

export interface Curve {
  points: CurvePoint[];
  /** What was asked for and could not be measured. */
  missing: Missing[];
  budgetMs: number;
  /** The required shapes of tonight. Without a real profile, `profile` is not among them. */
  required: readonly World[];
}

export function label({ points, missing, budgetMs, required }: Curve): Pick<Finding, "label" | "why" | "worldsAffected" | "worldsTested"> {
  const at = (world: World, size: number): CurvePoint | undefined =>
    points.find((point) => point.world === world && point.size === size);
  const worlds = [...new Set(points.map((point) => point.world))];
  const worldsTested = worlds.filter((world) => at(world, FROM) && at(world, TARGET));
  const climbing = worldsTested.filter((world) => climbs(at(world, FROM)!, at(world, TARGET)!));
  const slow = (world: World): boolean =>
    [TARGET, BEYOND].some((size) => (at(world, size)?.ms ?? 0) > budgetMs);
  const worldsAffected = climbing.filter(slow);

  if (worldsAffected.some((world) => required.includes(world))) {
    const why = worldsAffected.map((world) => describe(world, at(world, FROM)!, at(world, BEYOND) ?? at(world, TARGET)!));
    if (worldsAffected.length === 1) why.push(`Only ${worldsAffected[0]} shows it, so this is a warning and not a certainty`);
    return { label: "climbs", why: `${why.join(". ")}.`, worldsAffected, worldsTested };
  }

  const gaps = required.flatMap((world) => [FROM, TARGET, BEYOND].filter((size) => at(world, size) === undefined).map((size) => {
    const reason = missing.find((each) => each.world === world && each.size === size)?.why ?? "it was not measured";
    return `${world} at size ${size}: ${reason}`;
  }));
  if (gaps.length > 0) {
    return { label: "not_assessed", why: `Not measured. ${gaps.join(". ")}.`, worldsAffected, worldsTested };
  }

  const slowOnly = worldsTested.filter((world) => slow(world) && !climbing.includes(world));
  const why = climbing.length > 0
    ? [`Its cost climbs in ${climbing.join(", ")}, but it stays within ${budgetMs} ms`]
    : ["Its cost does not climb with the data"];
  if (worldsAffected.length > 0) why.push(`It is over budget only in ${worldsAffected.join(", ")}, which is not a required world`);
  if (slowOnly.length > 0) why.push(`It is over budget in ${slowOnly.join(", ")} without climbing`);
  return { label: "leave_it_alone", why: `${why.join(". ")}.`, worldsAffected, worldsTested };
}

function climbs(small: CurvePoint, large: CurvePoint): boolean {
  const moreQueries = large.queries > small.queries && large.queries >= 2 * small.queries;
  return moreQueries || (large.rowsHandled > MIN_ROWS && large.rowsHandled >= 3 * small.rowsHandled);
}

function describe(world: World, small: CurvePoint, large: CurvePoint): string {
  return `In ${world}, from size ${small.size} to ${large.size}, rows handled went from ${small.rowsHandled} to ` +
    `${large.rowsHandled} and queries from ${small.queries} to ${large.queries}. It took ${Math.round(large.ms)} ms`;
}
