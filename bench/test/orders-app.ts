import { execFile } from "node:child_process";
import { once } from "node:events";
import { cp, readFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { Finding, World } from "../../packages/contracts/src/index.ts";
import { spawnCommand, TargetConfig } from "../../packages/harvester/src/index.ts";

export const BENCH = path.resolve(import.meta.dirname, "..");
const APP = path.join(BENCH, "apps/orders");
const START_TIMEOUT_MS = 30_000;

/** `bench/expected.json`. */
export interface Expected {
  app: string;
  endpoints: {
    request: string;
    kind: "read" | "write";
    label: Finding["label"];
    /** Worlds that must show the problem. Others may show it too. */
    shownBy: World[];
    needsPerson: boolean;
    why: string;
  }[];
  repairs: { patch: string; request: string; style: string }[];
}

export async function readExpected(): Promise<Expected> {
  return JSON.parse(await readFile(path.join(BENCH, "expected.json"), "utf8")) as Expected;
}

/** A copy of the bench app in its own folder, repaired if a patch is given, with its packages installed. */
export class Checkout {
  readonly folder: string;
  readonly #config: TargetConfig;

  private constructor(folder: string, config: TargetConfig) {
    this.folder = folder;
    this.#config = config;
  }

  static async create(folder: string, patch?: string): Promise<Checkout> {
    await cp(APP, folder, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
    if (patch !== undefined) {
      // Inside another repository, git apply would skip every file and still report success.
      const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(folder) };
      await promisify(execFile)("git", ["apply", path.join(BENCH, "repairs", patch)], { cwd: folder, env });
    }
    const config = TargetConfig.parse(JSON.parse(await readFile(path.join(folder, "gp.target.json"), "utf8")));
    const checkout = new Checkout(folder, config);
    await checkout.#run(config.install, {});
    return checkout;
  }

  async migrate(databaseUrl: string): Promise<void> {
    await this.#run(this.#config.migrate, { [this.#config.env.databaseUrl]: databaseUrl });
  }

  /** Runs the app's own tests and returns what they printed. Throws when one fails. */
  async test(baseUrl: string): Promise<string> {
    return this.#run(this.#config.test, { [this.#config.env.baseUrl]: baseUrl });
  }

  /** Runs the app while `use` works with it. */
  async serve<T>(databaseUrl: string, use: (baseUrl: string) => Promise<T>): Promise<T> {
    const port = await freePort();
    const { env, healthPath, start } = this.#config;
    const child = spawnCommand(start, {
      cwd: this.folder,
      env: { ...process.env, [env.databaseUrl]: databaseUrl, [env.port]: String(port) },
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exited = once(child, "exit");
    try {
      const baseUrl = `http://127.0.0.1:${port}`;
      const deadline = Date.now() + START_TIMEOUT_MS;
      while (!(await isHealthy(baseUrl + healthPath))) {
        if (child.exitCode !== null || Date.now() > deadline) throw new Error("The bench app did not start");
        await sleep(50);
      }
      return await use(baseUrl);
    } finally {
      child.kill();
      await exited;
    }
  }

  async #run(command: TargetConfig["install"], env: Record<string, string>): Promise<string> {
    const child = spawnCommand(command, {
      cwd: this.folder, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout!.on("data", (data: Buffer) => { output += data.toString(); });
    child.stderr!.on("data", (data: Buffer) => { output += data.toString(); });
    await once(child, "close");
    if (child.exitCode !== 0) {
      throw new Error(`${command.join(" ")} ended with ${child.exitCode} in ${this.folder}\n${output}`);
    }
    return output;
  }
}

async function isHealthy(url: string): Promise<boolean> {
  return fetch(url).then((response) => response.ok, () => false);
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}
