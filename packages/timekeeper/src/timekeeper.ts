import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { PlanTotals } from "./plans.ts";
import { hash16, measurementId, type Counted, type MeasurementStore, type Saved } from "./store.ts";
import {
  normalise, ReplaySession, RequestTimeout, runCommand, startApp,
  type RecordedRequest, type RequestPack, type RunningApp, type SendOptions, type Server, type Special, type TargetConfig,
  type World,
} from "./workspace.ts";

export const BASE_TIMEOUT_MS = 180_000;
const TIMED_RUNS = 5;
const MORE_RUNS = 10;
/** A time this close to the budget could land on either side of it, so it is measured longer. */
const NEAR_BUDGET = 0.2;
/** A request slower than this gets its first run only. Its time is far from any budget. */
const LONG_RUN_MS = 10_000;
const IDLE_MS = 1000;
const MIGRATE_TIMEOUT_MS = 600_000;

export interface TimekeeperOptions {
  server: Server;
  store: MeasurementStore;
  pack: RequestPack;
  datasetVersion: string;
  log?: ((line: string) => void) | undefined;
  /** Stops the work. Measurements that are finished by then stay saved. */
  signal?: AbortSignal | undefined;
}

export interface Job {
  commit: string;
  /** The files of that commit, with its packages installed. */
  folder: string;
  config: TargetConfig;
  /** The commit may bring migrations that the world does not have. */
  migrate: boolean;
  world: { world: World; size: number; special: Special | null; template: string };
  requests: RecordedRequest[];
  budgetMs: number;
  timeoutMs?: number;
}

interface Task {
  id: string;
  request: RecordedRequest;
}

/** Measures requests one at a time. The caller holds the lock, so that nothing else is measured meanwhile. */
export class Timekeeper {
  readonly #options: TimekeeperOptions;

  constructor(options: TimekeeperOptions) {
    this.#options = options;
  }

  idOf(job: Pick<Job, "commit" | "world">, request: string): string {
    const { datasetVersion, server } = this.#options;
    const { world, size, special } = job.world;
    return measurementId({ commit: job.commit, request, world, size, special, datasetVersion, settingsHash: server.settingsHash });
  }

  /** Measures every request of the job that was not measured before, on one fresh copy of the world. */
  async measure(job: Job): Promise<Map<string, Saved>> {
    const { server, store, signal } = this.#options;
    const results = new Map<string, Saved>();
    const tasks: Task[] = [];
    // Writes go last, so that every read sees the world as it was built.
    for (const request of [...job.requests].sort((a, b) => Number(a.kind === "write") - Number(b.kind === "write"))) {
      const id = this.idOf(job, request.request);
      const saved = await store.saved(id);
      if (saved === undefined) tasks.push({ id, request });
      else results.set(request.request, saved);
    }
    if (tasks.length === 0) return results;

    signal?.throwIfAborted();
    const database = `gp_run_${hash16([job.commit, job.world.template, process.pid])}`;
    await server.dropDatabase(database);
    try {
      await server.copyTemplate(job.world.template, database);
      if (job.migrate) await this.#migrate(job, database);
      const run = new WorldRun(this.#options, job, database, results);
      await run.count(tasks);
      await run.time(tasks);
    } finally {
      await server.dropDatabase(database);
    }
    return results;
  }

  async #migrate({ config, folder }: Job, database: string): Promise<void> {
    const { server } = this.#options;
    const env = { [config.env.databaseUrl]: server.url(database) };
    await runCommand(config.migrate, { cwd: folder, env, timeoutMs: MIGRATE_TIMEOUT_MS });
    const client = await server.connect(database);
    try {
      await client.query("ANALYZE");
    } finally {
      await client.end();
    }
  }
}

/** The two passes over one copy of a world. */
class WorldRun {
  readonly #options: TimekeeperOptions;
  readonly #job: Job;
  readonly #database: string;
  readonly #results: Map<string, Saved>;
  readonly #timeoutMs: number;

  constructor(options: TimekeeperOptions, job: Job, database: string, results: Map<string, Saved>) {
    this.#options = options;
    this.#job = job;
    this.#database = database;
    this.#results = results;
    this.#timeoutMs = job.timeoutMs ?? BASE_TIMEOUT_MS;
  }

  /** Sends each request once while Postgres logs the plan of every statement. */
  async count(tasks: Task[]): Promise<void> {
    const { server, store, pack } = this.#options;
    const open: Task[] = [];
    for (const task of tasks) if (await store.counted(task.id) === undefined) open.push(task);
    if (open.length === 0) return;

    // The setting applies to connections that are opened afterwards, so the app starts after it.
    await server.captureStatements(this.#database, true);
    let background: string[] = [];
    try {
      await this.#eachWithApp(open, async ({ id, request }, session) => {
        const options = this.#send("c0");
        await session.logIn(request, options);
        await server.takePlans(this.#database, () => undefined);
        const { status, body } = await session.send(request, options);
        await sleep(50); // Some drivers answer just before Postgres logs the last plan.
        const totals = new PlanTotals();
        await server.takePlans(this.#database, ({ explain }) => {
          if (!background.includes(String(explain["Query Text"]))) totals.add(explain);
        });
        const answer = JSON.stringify(sortKeys(normalise(request.request, status, body, pack.normalise)));
        const fingerprint = `sha256:${createHash("sha256").update(answer).digest("hex")}`;
        await store.saveCounted(id, { ...totals.counts, status, fingerprint, background }, answer, totals.statements);
      }, async () => { background = await this.#watchIdleApp(); });
    } finally {
      await server.captureStatements(this.#database, false);
    }
  }

  /** Times the requests without the cost of logging plans. */
  async time(tasks: Task[]): Promise<void> {
    const { server, store, log } = this.#options;
    const { world, size, special } = this.#job.world;
    await this.#eachWithApp(tasks.filter((task) => !this.#results.has(task.request.request)), async ({ id, request }, session) => {
      const counted = await store.counted(id) as Counted;
      await session.logIn(request, this.#send("login"));
      await server.emptyCache();
      const once = async (run: number): Promise<number> => (await session.send(request, this.#send(`t${run}`))).ms;
      const runs = await timedRuns(once, this.#job.budgetMs);
      const { status, background, ...rest } = counted;
      const ms = Math.round(median(runs) * 1000) / 1000;
      await this.#finish(id, request, { measurement: { measurementId: id, ms, ...rest }, status, problem: null, runs, background });
      log?.(`${world}/${size}/${special ?? "base"} ${request.request}: ${ms.toFixed(1)} ms, ${rest.rowsHandled} rows, ${rest.queries} queries`);
    });
  }

  async #finish(id: string, request: RecordedRequest, saved: Saved): Promise<void> {
    await this.#options.store.save(id, saved);
    this.#results.set(request.request, saved);
  }

  /** Runs `work` for each task. The app starts again after a failure, because it may have crashed or still be busy. */
  async #eachWithApp(
    tasks: Task[], work: (task: Task, session: ReplaySession) => Promise<void>, ready: () => Promise<void> = () => Promise.resolve(),
  ): Promise<void> {
    const { server, pack, signal, log } = this.#options;
    let app: RunningApp | undefined;
    let session: ReplaySession | undefined;
    try {
      for (const task of tasks) {
        signal?.throwIfAborted();
        if (app === undefined || session === undefined) {
          app = await startApp(this.#job.folder, this.#job.config, server.url(this.#database));
          session = new ReplaySession(app.baseUrl, pack);
          await ready();
        }
        try {
          await work(task, session);
        } catch (error) {
          signal?.throwIfAborted();
          const problem = (error as Error).message;
          log?.(`${task.request.request}: ${problem}`);
          const saved: Saved = { measurement: null, status: null, problem, runs: [], background: [] };
          // A slow original gets one long run, and is not tried again. Any other failure may pass next time.
          if (error instanceof RequestTimeout) await this.#finish(task.id, task.request, saved);
          else this.#results.set(task.request.request, saved);
          await app.stop();
          await server.disconnect(this.#database);
          app = undefined;
        }
      }
    } finally {
      await app?.stop();
    }
  }

  /** The statements that the app runs when nobody asks for anything. */
  async #watchIdleApp(): Promise<string[]> {
    const { server } = this.#options;
    const texts = new Set<string>();
    await server.takePlans(this.#database, () => undefined);
    await sleep(IDLE_MS);
    await server.takePlans(this.#database, ({ explain }) => texts.add(String(explain["Query Text"])));
    return [...texts];
  }

  #send(unique: string): SendOptions {
    return { unique, timeoutMs: this.#timeoutMs, signal: this.#options.signal };
  }
}

/** One run to warm up, then the runs whose median counts. A very slow request keeps its first run instead. */
export async function timedRuns(once: (run: number) => Promise<number>, budgetMs: number): Promise<number[]> {
  const first = await once(0);
  if (first > LONG_RUN_MS) return [first];
  const runs: number[] = [];
  while (runs.length < TIMED_RUNS) runs.push(await once(runs.length + 1));
  if (Math.abs(median(runs) - budgetMs) <= NEAR_BUDGET * budgetMs) {
    while (runs.length < TIMED_RUNS + MORE_RUNS) runs.push(await once(runs.length + 1));
  }
  return runs;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** Two answers that differ only in the order of their keys are equal. The order of a list still counts. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, inner]) => [key, sortKeys(inner)]));
}
