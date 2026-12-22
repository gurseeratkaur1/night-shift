import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { gardenerRepair, planGrowth, type Gardener } from "./gardener.ts";
import { GrowthPlan } from "./plan.ts";
import { completePlan } from "./rules.ts";
import { readSchema } from "./schema.ts";
import { VARIANTS, type Variant } from "./shape.ts";
import { buildWorld, type BuiltWorld, type WorldRequest } from "./world.ts";
import { ShapeProfile, startServer, World, type Server } from "./workspace.ts";

const SIZES = [1, 10, 100, 200];
const USAGE = `Usage:
  gp-grow --db <gp_source> --world <name> --size <n> [--special <name>] [--seed 41] [--out runs/worlds/]
  gp-grow --db <gp_source> --all [--seed 41] [--out runs/worlds/]

  --root <table>      the table whose rows are the customers
  --customer <key>    the test customer. Default: the one with the most rows
  --limit <n>         the largest LIMIT in the app's requests. Default: 100
  --profile <file>    a shape profile, for the profile world
  --plan <file>       a growth plan to use as it is
  --source <file>     source code to show to the Gardener

GP_GARDENER_MODEL names the Gardener's model, such as anthropic:claude-sonnet-4-6. Without it, rules make the plan.`;

/** The request cannot be answered, however often it is tried. */
class InvalidRequest extends Error {}

type Asked = Pick<WorldRequest, "world" | "size" | "special">;

export interface CommandOptions {
  start?: () => Promise<Server>;
  print?: (text: string) => void;
  log?: (line: string) => void;
}

/** Runs gp-grow and returns its exit code: 0, 2 for an invalid request, or 1. */
export async function main(args: string[], options: CommandOptions = {}): Promise<number> {
  const print = options.print ?? ((text) => process.stdout.write(`${text}\n`));
  const log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  try {
    const request = await readRequest(args);
    const server = await (options.start ?? startServer)();
    try {
      print(JSON.stringify(await growAll(server, request, log)));
    } finally {
      await server.stop();
    }
    return 0;
  } catch (error) {
    log((error as Error).message);
    return error instanceof InvalidRequest ? 2 : 1;
  }
}

type Request = Awaited<ReturnType<typeof readRequest>>;

async function readRequest(args: string[]) {
  const text = { type: "string" } as const;
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        db: text, world: text, size: text, special: text, all: { type: "boolean" }, seed: text, out: text, root: text,
        customer: text, limit: text, profile: text, plan: text, source: text,
      },
    }));
  } catch (error) {
    throw new InvalidRequest(`${(error as Error).message}\n${USAGE}`);
  }
  const { db, world, special, all = false } = values;
  if (db === undefined || !/^gp_\w+$/.test(db)) throw new InvalidRequest(`--db must name one of our databases, gp_…\n${USAGE}`);
  if (all === (world !== undefined)) throw new InvalidRequest(`Give either --world or --all\n${USAGE}`);
  const profile = values.profile === undefined ? undefined : await readJson(values.profile, ShapeProfile);

  let worlds: Asked[];
  if (all) {
    worlds = everyWorld(profile !== undefined);
  } else {
    const parsed = World.safeParse(world);
    if (!parsed.success || parsed.data === "seed") throw new InvalidRequest(`There is no world ${world} to grow`);
    if (parsed.data === "profile" && profile === undefined) throw new InvalidRequest("The profile world needs --profile");
    const variant = VARIANTS.find((each) => each === special) ?? null;
    if (special !== undefined && (variant === null || parsed.data !== "awkward")) {
      throw new InvalidRequest(`There is no world ${parsed.data} with the special case ${special}`);
    }
    worlds = [{ world: parsed.data, size: wholeNumber("size", values.size), special: variant }];
  }
  const gardenerModel = process.env["GP_GARDENER_MODEL"];
  return {
    source: db, worlds, profile, root: values.root, testCustomer: values.customer,
    seed: wholeNumber("seed", values.seed ?? "41"), maxLimit: wholeNumber("limit", values.limit ?? "100"),
    out: values.out ?? "runs/worlds",
    plan: values.plan === undefined ? undefined : await readJson(values.plan, GrowthPlan),
    code: values.source === undefined ? undefined : await readText(values.source),
    gardener: gardenerModel ? { model: gardenerModel } satisfies Gardener : undefined,
  };
}

function wholeNumber(name: string, text: string | undefined): number {
  if (text === undefined || !/^[1-9]\d{0,8}$/.test(text)) throw new InvalidRequest(`--${name} must be a whole number above 0`);
  return Number(text);
}

async function readText(file: string): Promise<string> {
  return readFile(file, "utf8").catch((error: Error) => { throw new InvalidRequest(error.message); });
}

async function readJson<T>(file: string, type: { parse: (value: unknown) => T }): Promise<T> {
  const text = await readText(file);
  try {
    return type.parse(JSON.parse(text));
  } catch (error) {
    throw new InvalidRequest(`${file}: ${(error as Error).message}`);
  }
}

/** The awkward world exists at size 1 only, once for each special case. */
export function everyWorld(withProfile: boolean): Asked[] {
  const shapes: World[] = ["popular_few", "whale", "wide", "even", ...withProfile ? ["profile" as const] : []];
  return [
    ...SIZES.flatMap((size) => shapes.map((world) => ({ world, size, special: null }))),
    ...[null, ...VARIANTS].map((special: Variant | null) => ({ world: "awkward" as const, size: 1, special })),
  ];
}

async function growAll(server: Server, request: Request, log: (line: string) => void): Promise<{ worlds: BuiltWorld[] }> {
  const { source, worlds, seed, maxLimit, testCustomer, profile, out, gardener } = request;
  if (!(await server.databases()).some((database) => database.name === source)) {
    throw new InvalidRequest(`There is no database ${source}`);
  }
  const plan = await choosePlan(server, request, log);
  await mkdir(out, { recursive: true });
  const built: BuiltWorld[] = [];
  for (const asked of worlds) {
    const started = performance.now();
    const world = await buildWorld(
      server, { source, ...asked, seed, maxLimit, testCustomer, profile },
      { plan, repair: gardener && gardenerRepair(gardener), log },
    );
    const file = path.join(out, `${world.info.worldId}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify(world, null, 2));
    await rename(`${file}.tmp`, file);
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    log(`${asked.world}/${asked.size}/${asked.special ?? "base"}: ${world.info.template} in ${seconds} s`);
    built.push(world);
  }
  return { worlds: built };
}

async function choosePlan(server: Server, request: Request, log: (line: string) => void): Promise<GrowthPlan> {
  const client = await server.connect(request.source);
  try {
    const schema = await readSchema(client);
    if (request.root !== undefined && !schema.has(request.root)) throw new InvalidRequest(`There is no table ${request.root}`);
    if (request.plan === undefined) {
      return await planGrowth(schema, { root: request.root, gardener: request.gardener, source: request.code, log });
    }
    try {
      return completePlan(request.plan, schema);
    } catch (error) {
      throw new InvalidRequest((error as Error).message);
    }
  } finally {
    await client.end();
  }
}
