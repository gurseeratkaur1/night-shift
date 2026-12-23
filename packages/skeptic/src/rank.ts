import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { PRODUCER, type Context } from "./context.ts";
import { loadDataset, type DatasetWorld } from "./dataset.ts";
import {
  checkOut, hash16, label, MeasurementStore, RankResult, REQUIRED_SHAPES, Timekeeper,
  type CurvePoint, type Finding, type Missing, type RankRequest,
} from "./workspace.ts";

interface Findings {
  points: CurvePoint[];
  missing: Missing[];
  /** The measurement of each point, to find its plans. */
  ids: string[];
}

/** Measures every request at every size, and says which ones climb. The costliest request comes first. */
export async function rank(request: RankRequest, context: Context): Promise<RankResult> {
  const { server, folder, log, signal } = context;
  const { repoPath, baseCommit, datasetVersion, budgetMs } = request;
  const { config, pack, worlds } = await loadDataset(folder, datasetVersion, baseCommit);
  const store = new MeasurementStore(folder);
  const timekeeper = new Timekeeper({ server, store, pack, datasetVersion, log, signal });
  const app = await checkOut(path.join(folder, "checkouts"), repoPath, baseCommit, config);

  const names = [...new Set(request.requests)];
  const recorded = pack.requests.filter((each) => names.includes(each.request));
  const found = new Map<string, Findings>(names.map((name) => [name, { points: [], missing: [], ids: [] }]));
  const templates = new Set((await server.databases()).map(({ name }) => name));
  // Small sizes first. A request that did not answer in time is then not tried on more rows of the same shape.
  const shapes = worlds.filter(({ world }) => world !== "awkward" && world !== "seed").sort((a, b) => a.size - b.size);
  for (const world of shapes) {
    const open = recorded.filter((each) => {
      const smaller = found.get(each.request)!.missing.find((gap) => gap.world === world.world && gap.why.includes("did not answer in"));
      if (smaller !== undefined) found.get(each.request)!.missing.push({ ...smaller, size: world.size });
      return smaller === undefined;
    });
    const saved = await measure(world, () => {
      if (!templates.has(world.template)) throw new Error(`the world ${world.template} no longer exists`);
      return timekeeper.measure({ commit: baseCommit, folder: app, config, migrate: false, world, requests: open, budgetMs });
    }, signal, log);
    for (const { request: name, status } of open) {
      const { points, missing, ids } = found.get(name)!;
      const result = typeof saved === "string" ? undefined : saved.get(name);
      const measurement = result?.measurement;
      const at = { world: world.world, size: world.size };
      if (measurement && result.status === status) {
        points.push({ ...at, ms: measurement.ms, rowsHandled: measurement.rowsHandled, queries: measurement.queries });
        ids.push(measurement.measurementId);
      } else if (measurement) {
        missing.push({ ...at, why: `it answered ${result.status} and not ${status}` });
      } else {
        missing.push({ ...at, why: typeof saved === "string" ? saved : result?.problem ?? "it was not measured" });
      }
    }
  }

  const shown = new Set(shapes.map(({ world }) => world));
  // Without a real profile there is no profile world. The other required shapes must be there.
  const required = REQUIRED_SHAPES.filter((world) => world !== "profile" || shown.has(world));
  const findings: Finding[] = [];
  for (const [name, { points, missing, ids }] of found) {
    const known = recorded.some((each) => each.request === name);
    const verdict = known
      ? label({ points, missing, budgetMs, required })
      : { label: "not_assessed" as const, why: "The request pack does not have this request.", worldsAffected: [], worldsTested: [] };
    findings.push({
      findingId: `f_${hash16([baseCommit, name, datasetVersion])}`, request: name, ...verdict, curve: points,
      planRefs: await keepPlans(context.runFolder, store, points, ids),
    });
  }
  findings.sort((a, b) => mostRows(b) - mostRows(a) || (a.request < b.request ? -1 : 1));
  return RankResult.parse({ schema: 2, producer: PRODUCER, datasetVersion, findings } satisfies RankResult);
}

/** What went wrong, in place of the measurements, when a whole world could not be used. */
async function measure<T>(
  { world, size }: DatasetWorld, work: () => Promise<T>, signal: AbortSignal | undefined, log: (line: string) => void,
): Promise<T | string> {
  if (signal?.aborted) return "out of time";
  try {
    return await work();
  } catch (error) {
    if (signal?.aborted) return "out of time";
    log(`${world}/${size}: ${(error as Error).message}`);
    return (error as Error).message;
  }
}

function mostRows({ curve }: Finding): number {
  return Math.max(0, ...curve.map((point) => point.rowsHandled));
}

/** Copies the plans of each world's largest size to the run folder, where the caller can read them. */
async function keepPlans(runFolder: string, store: MeasurementStore, points: CurvePoint[], ids: string[]): Promise<string[]> {
  const largest = new Map(points.map((point, index) => [point.world, ids[index]!])); // Sizes ascend, so the last one stays.
  if (largest.size > 0) await mkdir(path.join(runFolder, "plans"), { recursive: true });
  const refs: string[] = [];
  for (const id of largest.values()) {
    await copyFile(store.plansFile(id), path.join(runFolder, "plans", `${id}.json`));
    refs.push(`plans/${id}.json`);
  }
  return refs;
}
