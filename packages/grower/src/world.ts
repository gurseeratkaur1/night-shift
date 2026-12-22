import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";
import { z } from "zod";
import { fillWorld, type FillResult, type FillSpec, type Repair, type ShapedLink } from "./fill.ts";
import { GrowthPlan } from "./plan.ts";
import { rulesPlan } from "./rules.ts";
import { readSchema, type Schema } from "./schema.ts";
import { MAX_GAP, worstGap, type Shape } from "./shape.ts";
import { hashContent, measureShape, moveSequences, rememberRows, verifyRows } from "./verify.ts";
import { quoteIdent, Special, WorldInfo, type Server } from "./workspace.ts";

/** Raise this when the same request would give other data, so that old worlds are built again. */
const GROWER_VERSION = 1;
const GIB = 2 ** 30;
const MIN_FREE_BYTES = 8 * GIB;
const MAX_USED_BYTES = 12 * GIB;

export interface WorldRequest extends FillSpec {
  /** One of our databases, as the app's tests left it. It is only read. */
  source: string;
}

const Measured = z.strictObject({
  children: z.number(), parentsWithChildren: z.number(), p50: z.number(), p90: z.number(), p99: z.number(),
  largest: z.number(), topShare: z.number(), testShare: z.number().nullable(),
});

/** A finished world. It is kept as the comment of its database, so the two can never disagree. */
export const BuiltWorld = z.strictObject({
  info: WorldInfo,
  special: Special.nullable(),
  plan: GrowthPlan,
  rows: z.record(z.string(), z.number()),
  links: z.array(z.strictObject({
    table: z.string(), columns: z.array(z.string()), parent: z.string(), target: Measured, measured: Measured,
  })),
  /** The key of the customer that requests should ask for. */
  testCustomer: z.array(z.string()).nullable(),
});
export type BuiltWorld = z.infer<typeof BuiltWorld>;

/** The world does not have the shape that it should have, so it was thrown away. */
export class WorldRejected extends Error {
  readonly worstGap: number;
  constructor(message: string, gap: number) {
    super(message);
    this.name = "WorldRejected";
    this.worstGap = gap;
  }
}

export function assertRoom(freeBytes: number, usedBytes: number): void {
  const gib = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GB`;
  if (freeBytes < MIN_FREE_BYTES) {
    throw new Error(`Only ${gib(freeBytes)} of disk are free. A world needs ${gib(MIN_FREE_BYTES)}`);
  }
  if (usedBytes > MAX_USED_BYTES) {
    throw new Error(`Our databases already take ${gib(usedBytes)}. The limit is ${gib(MAX_USED_BYTES)}`);
  }
}

export interface BuildOptions {
  /** The default is the plan from the rules. */
  plan?: GrowthPlan | undefined;
  repair?: Repair | undefined;
  log?: ((line: string) => void) | undefined;
}

/** Builds one world as a template, or returns the one that an earlier call built. */
export async function buildWorld(server: Server, request: WorldRequest, options: BuildOptions = {}): Promise<BuiltWorld> {
  const { source, ...spec } = request;
  const log = options.log ?? (() => undefined);
  const original = await inspect(server, source);
  // Parsing puts the keys in one order, so that equal plans have equal hashes.
  const plan = GrowthPlan.parse(options.plan ?? rulesPlan(original.schema));
  const hash = createHash("sha256").update(JSON.stringify([
    GROWER_VERSION, original.hash, plan, spec.world, spec.size, spec.special, spec.seed, spec.testCustomer ?? null,
    spec.special === "ties" ? spec.maxLimit : null, spec.world === "profile" ? spec.profile ?? null : null,
  ])).digest("hex").slice(0, 16);
  const template = `gp_tpl_${hash}`;

  const databases = await server.databases();
  const finished = databases.find((database) => database.name === template);
  if (finished !== undefined) return BuiltWorld.parse(JSON.parse(finished.comment ?? "null"));

  const { bavail, bsize } = await statfs(await server.dataDirectory());
  assertRoom(bavail * bsize, databases.reduce((sum, database) => sum + database.bytes, 0));

  const building = `gp_build_${hash}`;
  await server.dropDatabase(building);
  try {
    await server.copyTemplate(source, building);
    const world = await grow(server, building, template, { spec, plan, repair: options.repair, log });
    await server.commentDatabase(building, JSON.stringify(world));
    await server.renameDatabase(building, template);
    return world;
  } catch (error) {
    await server.dropDatabase(building);
    throw error;
  }
}

async function inspect(server: Server, source: string): Promise<{ schema: Schema; hash: string }> {
  const client = await server.connect(source);
  try {
    const schema = await readSchema(client);
    const rules = JSON.stringify([...schema.values()]);
    return { schema, hash: createHash("sha256").update(rules).update(await hashContent(client, schema)).digest("hex") };
  } finally {
    await client.end();
  }
}

async function grow(
  server: Server, database: string, template: string,
  { spec, plan, repair, log }: { spec: FillSpec; plan: GrowthPlan; repair: Repair | undefined; log: (line: string) => void },
): Promise<BuiltWorld> {
  const client = await server.connect(database);
  try {
    const schema = await readSchema(client);
    const before = await rememberRows(client, schema);
    const result = await fillWorld(client, schema, plan, spec, repair);
    if (result.links.length === 0) {
      // Without a grown link there is no shape to compare, and such a world would pass every check.
      const reasons = [...result.notGrown].map(([table, why]) => `${table}: ${why}`).join("; ");
      throw new WorldRejected(`No table grew with the customers. ${reasons || "No table links to another one"}`, 1);
    }
    await client.query("DROP SCHEMA gp_work CASCADE");
    await verifyRows(client, schema, before);
    await moveSequences(client, schema);
    await client.query("VACUUM (ANALYZE)");

    const links: BuiltWorld["links"] = [];
    let worst = { gap: 0, name: "" };
    for (const { testKey, ...link } of result.links) {
      const measured = await measureShape(client, schema, { ...link, testKey });
      const gap = worstGap(link.target, measured);
      if (gap >= worst.gap) worst = { gap, name: `${link.table}.${link.columns.join()}` };
      links.push({ ...link, measured });
    }
    log(`${template}: worst shape gap ${worst.gap.toFixed(4)} of ${links.length} links`);
    if (worst.gap > MAX_GAP) {
      throw new WorldRejected(
        `${worst.name} misses the shape of ${spec.world} by ${worst.gap.toFixed(2)}. The limit is ${MAX_GAP}`, worst.gap);
    }
    const grown = await readSchema(client);
    return BuiltWorld.parse({
      info: describe(template, spec, result, links, worst.gap),
      special: spec.special, plan, links, testCustomer: result.testCustomer,
      rows: Object.fromEntries([...grown.values()].map((table) => [table.name, table.rows])),
    });
  } finally {
    await client.end();
  }
}

function describe(
  template: string, spec: FillSpec, result: FillResult, links: (Omit<ShapedLink, "testKey"> & { measured: Shape })[], gap: number,
): WorldInfo {
  const shown = [...links].sort((a, b) => b.target.children - a.target.children)[0];
  let checkSql: string | null = null;
  if (shown !== undefined) {
    const columns = shown.columns.map(quoteIdent).join(", ");
    const table = shown.table.split(".").map(quoteIdent).join(".");
    checkSql = `SELECT max(n) AS largest, max(n)::float8 / sum(n) AS share_of_largest, count(*) AS with_rows ` +
      `FROM (SELECT count(*) AS n FROM ${table} GROUP BY ${columns}) AS x;`;
  }
  return {
    worldId: template.replace("gp_tpl_", "w_"), shape: spec.world, scale: spec.size, seed: spec.seed, template,
    shapeMatch: { status: "pass", worstGap: gap },
    notGrown: [...result.notGrown].map(([table, why]) => `${table}: ${why}`),
    assumptions: result.assumptions, checkSql,
  };
}
