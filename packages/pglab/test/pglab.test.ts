import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { makeExecutable } from "../src/cluster.ts";
import { quoteIdent, startServer, type Server } from "../src/index.ts";

const TIMEOUT = 120_000;
vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

let root: string;
beforeAll(async () => {
  vi.stubEnv("GP_DATABASE_URL", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-pglab-"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function postmasterPid(folder: string): Promise<number> {
  const file = await readFile(path.join(folder, "data", "postmaster.pid"), "utf8");
  return Number(file.split("\n")[0]);
}

async function query<T extends object>(server: Server, db: string, sql: string): Promise<T[]> {
  const client = await server.connect(db);
  try {
    return (await client.query<T>(sql)).rows;
  } finally {
    await client.end();
  }
}

async function databases(server: Server, via: string): Promise<string[]> {
  const rows = await query<{ datname: string }>(
    server, via, "SELECT datname FROM pg_database WHERE datname LIKE 'gp%' ORDER BY datname",
  );
  return rows.map((row) => row.datname);
}

test("quoteIdent quotes quotes", () => {
  expect(quoteIdent('a"b')).toBe('"a""b"');
});

test("makes a program executable, and leaves one that is alone", async () => {
  const file = path.join(root, "program");
  await writeFile(file, "");
  await chmod(file, 0o644);
  await makeExecutable(file);
  // Windows has no such permission, and only keeps the one to write.
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o755);
  const { ctimeMs } = await stat(file);
  await makeExecutable(file);
  if (process.platform !== "win32") expect((await stat(file)).ctimeMs).toBe(ctimeMs);
});

describe("a running server", () => {
  let server: Server;
  let folder: string;
  beforeAll(async () => {
    folder = path.join(root, "main");
    server = await startServer({ folder });
    await server.createDatabase("gp_tpl_a");
    await query(server, "gp_tpl_a", "CREATE TABLE t AS SELECT g AS id FROM generate_series(1, 1000) g");
  });
  afterAll(() => server.stop());

  test("copies a template and captures plans of that copy only", async () => {
    await server.copyTemplate("gp_tpl_a", "gp_run_a");
    await server.captureStatements("gp_run_a", true);
    // Longer than one pipe write, from several connections at once.
    const long = "x".repeat(20_000);
    await Promise.all([1, 2, 3, 4].map((n) =>
      query(server, "gp_run_a", `SELECT count(*) FROM t WHERE id > ${n} AND '${long}' <> ''`)));
    await query(server, "gp_tpl_a", "SELECT 'other database' FROM t");

    const plans = await server.capturedPlans("gp_run_a");
    expect(plans).toHaveLength(4);
    expect(new Set(plans.map((plan) => plan.pid)).size).toBe(4);
    for (const { explain } of plans) {
      expect(explain["Query Text"]).toContain("FROM t");
      expect(explain["Plan"]).toMatchObject({ "Node Type": "Aggregate", "Actual Loops": 1 });
      expect(explain["Plan"]).toHaveProperty("Shared Hit Blocks");
    }

    await server.captureStatements("gp_run_a", false);
    await query(server, "gp_run_a", "SELECT count(*) FROM t");
    expect(await server.capturedPlans("gp_run_a")).toHaveLength(4);

    await server.dropDatabase("gp_run_a");
    expect(await databases(server, "gp_tpl_a")).toEqual(["gp_tpl_a"]);
    await expect(server.capturedPlans("gp_run_a")).rejects.toThrow("were not captured");
  });

  test("takes the plans since the last call, also when they span many reads of the log", async () => {
    const take = async (): Promise<string[]> => {
      const texts: string[] = [];
      await server.takePlans("gp_run_b", ({ explain }) => texts.push(String(explain["Query Text"]).slice(0, 8)));
      return texts;
    };
    await server.copyTemplate("gp_tpl_a", "gp_run_b");
    await expect(server.takePlans("gp_run_b", () => undefined)).rejects.toThrow("were not captured");
    await server.captureStatements("gp_run_b", true);
    const long = "é".repeat(300_000);
    for (const n of [1, 2, 3]) await query(server, "gp_run_b", `SELECT ${n} WHERE '${long}' <> ''`);
    expect(await take()).toEqual(["SELECT 1", "SELECT 2", "SELECT 3"]);
    expect(await take()).toEqual([]);
    await query(server, "gp_run_b", "SELECT 4");
    expect(await take()).toEqual(["SELECT 4"]);
    expect(await server.capturedPlans("gp_run_b")).toHaveLength(4);
    await server.dropLeftovers("gp_run_");
    expect(await databases(server, "gp_tpl_a")).toEqual(["gp_tpl_a"]);
    await expect(server.dropLeftovers("")).rejects.toThrow("Refusing database");
  });

  test("empties the cache and ends connections", async () => {
    await query(server, "gp_tpl_a", "SELECT count(*) FROM t");
    const cached = `SELECT heap_blks_hit::int AS hit, heap_blks_read::int AS read FROM pg_statio_user_tables WHERE relname = 't'`;
    const [before] = await query<{ read: number }>(server, "gp_tpl_a", cached);
    await server.emptyCache();
    await query(server, "gp_tpl_a", "SELECT count(*) FROM t");
    const [after] = await query<{ read: number }>(server, "gp_tpl_a", cached);
    expect(after!.read).toBeGreaterThan(before!.read);

    const client = await server.connect("gp_tpl_a");
    const stuck = expect(client.query("SELECT pg_sleep(60)")).rejects.toThrow();
    await server.disconnect("gp_tpl_a");
    await stuck;
  });

  test("renames, describes and lists our databases", async () => {
    const comment = `it's {"a": "\\"}`;
    await server.createDatabase("gp_build_b");
    await server.commentDatabase("gp_build_b", comment);
    await server.renameDatabase("gp_build_b", "gp_tpl_b");
    const [a, b, ...others] = await server.databases();
    expect(a).toMatchObject({ name: "gp_tpl_a", comment: null });
    expect(b).toMatchObject({ name: "gp_tpl_b", comment });
    expect(b!.bytes).toBeGreaterThan(1_000_000);
    expect(others).toEqual([]);
    await server.dropDatabase("gp_tpl_b");
    expect(path.resolve(await server.dataDirectory())).toBe(path.join(folder, "data"));
  });

  test("uses the settings from the plan", async () => {
    const rows = await query<{ name: string; setting: string }>(server, "gp_tpl_a", `
      SELECT name, setting FROM pg_settings WHERE name IN
        ('shared_preload_libraries', 'max_parallel_workers_per_gather', 'jit', 'fsync', 'listen_addresses')`);
    expect(Object.fromEntries(rows.map((row) => [row.name, row.setting]))).toEqual({
      shared_preload_libraries: "pg_stat_statements,auto_explain",
      max_parallel_workers_per_gather: "0",
      jit: "off",
      fsync: "off",
      listen_addresses: "127.0.0.1",
    });
    expect(server.settingsHash).toMatch(/^s_[0-9a-f]{16}$/);
  });

  test.each(["postgres", "orders", "GP_X", "gp_", 'gp_a"b', `gp_${"a".repeat(61)}`])(
    "refuses database %j", async (name) => {
      await expect(server.dropDatabase(name)).rejects.toThrow("Refusing database");
      await expect(server.createDatabase(name)).rejects.toThrow("Refusing database");
      await expect(server.connect(name)).rejects.toThrow("Refusing database");
      await expect(server.copyTemplate("gp_tpl_a", name)).rejects.toThrow("Refusing database");
      await expect(server.captureStatements(name, true)).rejects.toThrow("Refusing database");
      await expect(server.renameDatabase("gp_tpl_a", name)).rejects.toThrow("Refusing database");
      await expect(server.renameDatabase(name, "gp_tpl_c")).rejects.toThrow("Refusing database");
      await expect(server.commentDatabase(name, "x")).rejects.toThrow("Refusing database");
    },
  );

  test("GP_DATABASE_URL uses another server, and does not stop it", async () => {
    vi.stubEnv("GP_DATABASE_URL", server.url("gp_tpl_a"));
    try {
      const other = await startServer();
      expect(other.settingsHash).toBe(server.settingsHash);
      await other.stop();
    } finally {
      vi.stubEnv("GP_DATABASE_URL", undefined);
    }
    expect(await databases(server, "gp_tpl_a")).toEqual(["gp_tpl_a"]);
  });
});

test.each([
  ["postgres://u:p@db.example.com/x", "Refusing host"],
  ["postgres://u:p@127.0.0.1/x?host=db.example.com", "host parameter"],
])("refuses to connect to %s", async (databaseUrl, reason) => {
  await expect(startServer({ databaseUrl })).rejects.toThrow(reason);
});

describe("stopping and recovering", () => {
  let server: Server | undefined;
  afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  test("stops cleanly, leaves no process and keeps its databases", async () => {
    const folder = path.join(root, "stop");
    server = await startServer({ folder });
    await server.createDatabase("gp_tpl_a");
    const open = await server.connect("gp_tpl_a");
    const { rows } = await open.query<{ pid: number }>("SELECT pid FROM pg_stat_activity");
    const pids = [await postmasterPid(folder), ...rows.map((row) => row.pid)];
    expect(pids.every(isAlive)).toBe(true);

    await server.stop();
    await server.stop(); // Stopping twice is harmless.
    await vi.waitFor(() => expect(pids.filter(isAlive)).toEqual([]), 10_000);
    await expect(open.query("SELECT 1")).rejects.toThrow();

    const hash = server.settingsHash;
    server = await startServer({ folder });
    expect(server.settingsHash).toBe(hash);
    expect(await databases(server, "gp_tpl_a")).toEqual(["gp_tpl_a"]);
  });

  test("recovers after Postgres is force-killed", async () => {
    const folder = path.join(root, "killed");
    server = await startServer({ folder });
    await server.createDatabase("gp_tpl_a");
    await query(server, "gp_tpl_a", "CREATE TABLE t AS SELECT 7 AS id");
    process.kill(await postmasterPid(folder), "SIGKILL");

    server = await startServer({ folder });
    expect(await query(server, "gp_tpl_a", "SELECT id FROM t")).toEqual([{ id: 7 }]);
  });

  test("takes over from a killed command and drops its half-built database", async () => {
    const folder = path.join(root, "orphan");
    const child = spawn(
      process.execPath, [path.join(import.meta.dirname, "hold-server.ts"), folder],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    await once(child.stdout, "data");
    const orphan = await postmasterPid(folder);
    child.kill("SIGKILL");
    await once(child, "exit");

    server = await startServer({ folder });
    expect(await databases(server, "gp_tpl_done")).toEqual(["gp_tpl_done"]);
    expect(await postmasterPid(folder)).not.toBe(orphan);
    expect(isAlive(orphan)).toBe(false);
  });
});
