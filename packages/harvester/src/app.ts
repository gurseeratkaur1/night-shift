import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { ManagedProcess } from "./command.ts";
import type { TargetConfig } from "./target.ts";

const START_TIMEOUT_MS = 60_000;

export interface RunningApp {
  baseUrl: string;
  stop: () => Promise<void>;
}

/** Starts the target app on a free port, and waits until its health path answers. */
export async function startApp(folder: string, config: TargetConfig, databaseUrl: string): Promise<RunningApp> {
  const port = await freePort();
  const child = new ManagedProcess(config.start, {
    cwd: folder, env: { [config.env.databaseUrl]: databaseUrl, [config.env.port]: String(port) },
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (!(await isHealthy(baseUrl + config.healthPath))) {
    if (child.ended || Date.now() > deadline) {
      await child.stop();
      throw new Error(`The app did not start: ${config.start.join(" ")}\n${child.output}`);
    }
    await sleep(50);
  }
  return { baseUrl, stop: () => child.stop() };
}

function isHealthy(url: string): Promise<boolean> {
  return fetch(url, { signal: AbortSignal.timeout(5000) }).then(async (response) => {
    await response.arrayBuffer();
    return response.ok;
  }, () => false);
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  probe.close();
  await once(probe, "close");
  return port;
}
