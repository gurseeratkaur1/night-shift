import { readFile } from "node:fs/promises";
import path from "node:path";
import { PRODUCER, type Context } from "./context.ts";
import { datasetVersion, saveDataset, type DatasetWorld } from "./dataset.ts";
import {
  buildWorld, checkOut, everyWorld, gardenerRepair, hash16, NightInputs, planGrowth, readSchema, readTargetConfig, RequestPack,
  runCommand, startApp, WorldRejected,
  type GrowthPlan, type PrepareRequest, type TargetConfig, type WorldInfo, type WorldRequest,
} from "./workspace.ts";

const SEED = 41;
const DEFAULT_LIMIT = 100;
const COMMAND_TIMEOUT_MS = 600_000;

/** Builds the worlds that the request names, and saves all that `rank` needs. */
export async function prepare(request: PrepareRequest, context: Context): Promise<NightInputs> {
  const { server, folder, log, signal } = context;
  const { repoPath, baseCommit } = request;
  const config = await readTargetConfig(repoPath, baseCommit);
  const pack = await readPack(folder, baseCommit);
  const app = await checkOut(path.join(folder, "checkouts"), repoPath, baseCommit, config);
  const source = await buildSource(context, app, baseCommit, config);

  const gardenerModel = process.env["GP_GARDENER_MODEL"];
  const gardener = gardenerModel ? { model: gardenerModel } : undefined;
  const plan = await choosePlan(context, source, gardener);
  const infos: WorldInfo[] = [];
  const worlds: DatasetWorld[] = [];
  for (const asked of worldsFor(request)) {
    signal?.throwIfAborted();
    const name = `${asked.world}/${asked.size}/${asked.special ?? "base"}`;
    try {
      const spec: WorldRequest = { source, ...asked, seed: SEED, maxLimit: largestLimit(pack) };
      const { info, special } = await buildWorld(server, spec, { plan, repair: gardener && gardenerRepair(gardener), log });
      log(`${name}: ${info.template}`);
      // WorldInfo has no field for the special case, so a sentence says it.
      const assumptions = asked.world === "awkward" ? [`This is ${name}.`, ...info.assumptions] : info.assumptions;
      infos.push({ ...info, assumptions });
      worlds.push({ world: asked.world, size: asked.size, special, template: info.template, notGrown: info.notGrown });
    } catch (error) {
      if (!(error instanceof WorldRejected)) throw error;
      log(`${name}: ${error.message}`);
      infos.push({
        worldId: `w_rejected_${hash16([source, name])}`, shape: asked.world, scale: asked.size, seed: SEED, template: "",
        shapeMatch: { status: "fail", worstGap: error.worstGap }, notGrown: [], assumptions: [`This is ${name}.`, error.message],
        checkSql: null,
      });
    }
  }
  worlds.push({ world: "seed", size: 1, special: null, template: source, notGrown: [] });
  if (request.worlds.includes("seed")) {
    infos.push({
      worldId: source.replace("gp_src_", "w_seed_"), shape: "seed", scale: 1, seed: SEED, template: source,
      shapeMatch: { status: "pass", worstGap: 0 }, notGrown: [], assumptions: ["The rows are those that the app's own tests left behind."],
      checkSql: null,
    });
  }

  const inputs = NightInputs.parse({
    schema: 2, producer: PRODUCER, baseCommit,
    datasetVersion: datasetVersion(baseCommit, config, pack, worlds),
    settingsHash: server.settingsHash,
    grade: "C", growthPerMonth: null, // Both need a real shape profile.
    requests: pack.requests.map(({ request: name, kind, ordered }) => ({ request: name, kind, ordered })),
    skippedRequests: pack.skipped,
    worlds: infos,
  } satisfies NightInputs);
  await saveDataset(folder, { inputs, config, pack, worlds });
  return inputs;
}

/** The awkward world exists at size 1 only. The profile world needs a shape profile, which grade C does not have. */
function worldsFor(request: PrepareRequest): Pick<WorldRequest, "world" | "size" | "special">[] {
  return [
    ...request.scales.flatMap((size) => request.worlds
      .filter((world) => !["awkward", "seed", "profile"].includes(world))
      .map((world) => ({ world, size, special: null }))),
    ...request.worlds.includes("awkward") ? everyWorld(false).filter(({ world }) => world === "awkward") : [],
  ];
}

/** GP_REQUEST_PACK names the pack. Otherwise it is the one that was harvested from this commit. */
async function readPack(folder: string, baseCommit: string): Promise<RequestPack> {
  const file = process.env["GP_REQUEST_PACK"] || path.join(folder, "packs", `${baseCommit}.json`);
  const text = await readFile(file, "utf8").catch((error: Error) => {
    throw new Error(`There is no request pack. GP_REQUEST_PACK can name one. ${error.message}`);
  });
  return RequestPack.parse(JSON.parse(text));
}

/** Ties must cross the largest cut-off of any request, or the ties check proves nothing. */
export function largestLimit(pack: RequestPack): number {
  const limits = pack.requests.flatMap(({ sql }) =>
    sql.flatMap((text) => [...text.matchAll(/\blimit\s+(\d{1,9})\b/gi)].map((match) => Number(match[1]))));
  return limits.length === 0 ? DEFAULT_LIMIT : Math.max(...limits);
}

/** The database as the app's own tests leave it. Every world grows around its rows. */
async function buildSource({ server, log }: Context, app: string, commit: string, config: TargetConfig): Promise<string> {
  const key = hash16([commit, config]);
  const source = `gp_src_${key}`;
  if ((await server.databases()).some(({ name }) => name === source)) return source;
  log("Running the app's own tests to fill a database");
  const building = `gp_build_src_${key}`;
  await server.createDatabase(building);
  const env = { [config.env.databaseUrl]: server.url(building) };
  await runCommand(config.migrate, { cwd: app, env, timeoutMs: COMMAND_TIMEOUT_MS });
  const running = await startApp(app, config, server.url(building));
  try {
    await runCommand(config.test, { cwd: app, env: { ...env, [config.env.baseUrl]: running.baseUrl }, timeoutMs: COMMAND_TIMEOUT_MS });
  } finally {
    await running.stop();
  }
  await server.disconnect(building);
  await server.renameDatabase(building, source);
  return source;
}

async function choosePlan({ server, log }: Context, source: string, gardener: { model: string } | undefined): Promise<GrowthPlan> {
  const client = await server.connect(source);
  try {
    return await planGrowth(await readSchema(client), { gardener, log });
  } finally {
    await client.end();
  }
}
