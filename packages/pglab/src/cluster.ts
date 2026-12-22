import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { access, chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";

const run = promisify(execFile);

const USER = "postgres";
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_S = 60;

/** Fixed, so that two measurements on one machine can be compared. They are part of settingsHash. */
const SETTINGS: Readonly<Record<string, string>> = {
  shared_preload_libraries: "pg_stat_statements,auto_explain",
  shared_buffers: "256MB",
  work_mem: "4MB",
  maintenance_work_mem: "256MB",
  effective_cache_size: "1GB",
  max_parallel_workers_per_gather: "0",
  jit: "off",
  // A background vacuum would disturb timings, and would block copying a template.
  autovacuum: "off",
  // Every database here is disposable, so a power cut may lose them. A killed Postgres may not:
  // synchronous_commit hands each commit to the operating system before reporting it.
  fsync: "off",
  synchronous_commit: "on",
  full_page_writes: "off",
  wal_level: "minimal",
  max_wal_senders: "0",
  max_wal_size: "2GB",
  timezone: "UTC",
  listen_addresses: "127.0.0.1",
  unix_socket_directories: "",
  // The collector keeps long plans from parallel connections apart, which plain stderr does not.
  logging_collector: "on",
  log_destination: "jsonlog",
  log_rotation_age: "0",
  log_rotation_size: "0",
};

interface Binaries { initdb: string; pg_ctl: string; postgres: string }

export interface Cluster {
  /** Connection URL of the maintenance database. */
  url: string;
  stop: () => Promise<void>;
}

/**
 * Starts Postgres on `folder`, which it creates on first use.
 * A server that a killed command left running on the same folder is stopped first.
 */
export async function startCluster(folder: string): Promise<Cluster> {
  const binaries = await loadBinaries();
  await mkdir(folder, { recursive: true });
  const dataDir = path.join(folder, "data");
  const password = await initialise(binaries, folder, dataDir);
  const logDir = path.join(folder, "log");
  await removeOldLogs(logDir);

  // Postgres can refuse to start for a moment while the processes of a killed server disappear.
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    // Inside the loop, because a leftover server that is still starting up refuses connections.
    await stopLeftover(binaries, dataDir, password);
    const port = await freePort();
    const startLog = path.join(folder, "start.log");
    const child = spawnPostgres(binaries, { dataDir, logDir, startLog, port });
    const url = `postgres://${USER}:${password}@127.0.0.1:${port}/postgres`;
    if (await becomesReady(child, url, deadline)) {
      return { url, stop: () => stopChild(binaries, dataDir, child) };
    }
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      const output = (await readFile(startLog, "utf8")).slice(-2000);
      throw new Error(`Postgres did not start on ${folder}. More is in ${logDir}.\n${output}`);
    }
    await sleep(500);
  }
}

async function loadBinaries(): Promise<Binaries> {
  const system = process.platform === "win32" ? "windows" : process.platform;
  const name = `@embedded-postgres/${system}-${process.arch}`;
  let binaries: Binaries;
  try {
    binaries = await import(name) as Binaries;
  } catch (error) {
    throw new Error(`No Postgres for this machine: ${name} is not installed`, { cause: error });
  }
  if (process.platform !== "win32") {
    for (const file of [binaries.initdb, binaries.pg_ctl, binaries.postgres]) await makeExecutable(file);
  }
  return binaries;
}

/** The macOS and Linux packages can arrive without the permission to run their programs. */
export async function makeExecutable(file: string): Promise<void> {
  const { mode } = await stat(file);
  if ((mode & 0o555) !== 0o555) await chmod(file, mode | 0o555);
}

/** Creates the data folder unless it exists, and returns the password of its user. */
async function initialise(binaries: Binaries, folder: string, dataDir: string): Promise<string> {
  const passwordFile = path.join(folder, "password");
  // The rename below comes last, so a data folder with this name is always complete.
  if (await exists(dataDir)) return readFile(passwordFile, "utf8");

  const building = path.join(folder, "data.building");
  await rm(building, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  const password = randomBytes(24).toString("hex");
  await writeFile(passwordFile, password, { mode: 0o600 });
  await run(binaries.initdb, [
    "-D", building, "-U", USER, `--pwfile=${passwordFile}`, "--auth=scram-sha-256",
    "--encoding=UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8",
    "--no-sync",
  ], { windowsHide: true });
  await renameWithRetry(building, dataDir);
  return password;
}

/** On Windows a virus scanner can hold new files open for a moment. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt === 20) throw error;
      await sleep(250);
    }
  }
}

/**
 * Stops a running server only when it accepts our password and reports our data folder.
 * A process ID alone could by now belong to some other program.
 */
async function stopLeftover(binaries: Binaries, dataDir: string, password: string): Promise<void> {
  const pidFile = await readFile(path.join(dataDir, "postmaster.pid"), "utf8").catch(() => "");
  const port = pidFile.split(/\r?\n/)[3];
  if (port === undefined || !/^\d+$/.test(port)) return;
  const running = await dataDirectoryAt(`postgres://${USER}:${password}@127.0.0.1:${port}/postgres`);
  if (running !== undefined && path.resolve(running) === path.resolve(dataDir)) {
    await pgStop(binaries, dataDir);
  }
}

async function dataDirectoryAt(url: string): Promise<string | undefined> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  client.on("error", () => undefined);
  try {
    await client.connect();
    const { rows } = await client.query<{ data_directory: string }>("SHOW data_directory");
    return rows[0]?.data_directory;
  } catch {
    return undefined; // Nothing answers there, or it is not our server.
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function removeOldLogs(logDir: string): Promise<void> {
  for (const file of await readdir(logDir).catch(() => [])) {
    // The last process of a killed server may still hold its log open. The next start removes it.
    await rm(path.join(logDir, file), { force: true }).catch(() => undefined);
  }
}

function spawnPostgres(
  binaries: Binaries,
  options: { dataDir: string; logDir: string; startLog: string; port: number },
): ChildProcess {
  const settings = {
    ...SETTINGS,
    port: String(options.port),
    log_directory: options.logDir,
    log_filename: `server-${Date.now()}.log`, // Postgres gives the JSON log the ending .json
  };
  const output = openSync(options.startLog, "w");
  try {
    return spawn(
      binaries.postgres,
      ["-D", options.dataDir, ...Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${value}`])],
      { stdio: ["ignore", output, output], windowsHide: true },
    );
  } finally {
    closeSync(output);
  }
}

/** False when the process ended or the deadline passed before it accepted a connection. */
async function becomesReady(child: ChildProcess, url: string, deadline: number): Promise<boolean> {
  let failed = false;
  child.once("error", () => { failed = true; });
  while (!failed && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    if (await dataDirectoryAt(url) !== undefined) return true;
    await sleep(100);
  }
  return false;
}

async function stopChild(binaries: Binaries, dataDir: string, child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    await pgStop(binaries, dataDir);
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  } finally {
    await exited;
  }
}

/** On Windows a signal from Node would kill Postgres without a clean shutdown. pg_ctl does not. */
async function pgStop(binaries: Binaries, dataDir: string): Promise<void> {
  await run(
    binaries.pg_ctl, ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", String(STOP_TIMEOUT_S)],
    { windowsHide: true },
  );
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function exists(file: string): Promise<boolean> {
  return access(file).then(() => true, () => false);
}
