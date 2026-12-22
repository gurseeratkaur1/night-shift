import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { main } from "../src/command.ts";
import { BuiltWorld, everyWorld } from "../src/index.ts";
import { TEAMS } from "./schemas.ts";
import { createSource, startServer } from "./setup.ts";

const TIMEOUT = 180_000;
vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

let root: string;
beforeAll(async () => {
  vi.stubEnv("GP_DATABASE_URL", undefined);
  vi.stubEnv("GP_GARDENER_MODEL", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-grow-"));
  const server = await startServer({ folder: path.join(root, "pg") });
  await createSource(server, "gp_src_teams", TEAMS);
  await server.stop();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

async function run(...args: string[]): Promise<{ code: number; out: string[]; log: string }> {
  const out: string[] = [];
  const log: string[] = [];
  const code = await main(args, {
    start: () => startServer({ folder: path.join(root, "pg") }),
    print: (text) => out.push(text), log: (line) => log.push(line),
  });
  return { code, out, log: log.join("\n") };
}

test("prints one JSON message and saves each world", async () => {
  const folder = path.join(root, "worlds");
  const args = ["--db", "gp_src_teams", "--world", "awkward", "--size", "1", "--special", "ties", "--limit", "50", "--out", folder];
  const { code, out, log } = await run(...args);
  expect(log).toContain("awkward/1/ties: gp_tpl_");
  expect(code).toBe(0);
  expect(out).toHaveLength(1);
  const [world] = (JSON.parse(out[0]!) as { worlds: BuiltWorld[] }).worlds;
  expect(BuiltWorld.parse(world)).toMatchObject({ special: "ties", info: { shape: "awkward", scale: 1, seed: 41 }, plan: { source: "rules" } });
  expect(await readdir(folder)).toEqual([`${world!.info.worldId}.json`]);
  expect(JSON.parse(await readFile(path.join(folder, `${world!.info.worldId}.json`), "utf8"))).toEqual(world);

  // The same plan from a file gives the same world, without building it again.
  const plan = path.join(root, "plan.json");
  await writeFile(plan, JSON.stringify(world!.plan));
  expect((await run(...args, "--plan", plan)).out).toEqual(out);
});

describe("refuses an invalid request with exit code 2", () => {
  const db = ["--db", "gp_src_teams"];
  test.each([
    [[], "--db must name"],
    [["--db", "production", "--all"], "--db must name"],
    [db, "either --world or --all"],
    [[...db, "--all", "--world", "whale"], "either --world or --all"],
    [[...db, "--world", "tiny", "--size", "1"], "There is no world tiny"],
    [[...db, "--world", "seed", "--size", "1"], "There is no world seed"],
    [[...db, "--world", "whale"], "--size must be a whole number"],
    [[...db, "--world", "whale", "--size", "1.5"], "--size must be a whole number"],
    [[...db, "--world", "whale", "--size", "1", "--special", "ties"], "with the special case ties"],
    [[...db, "--world", "awkward", "--size", "1", "--special", "suite"], "with the special case suite"],
    [[...db, "--world", "profile", "--size", "1"], "needs --profile"],
    [[...db, "--world", "whale", "--size", "1", "--profile", "missing.json"], "ENOENT"],
    [[...db, "--world", "whale", "--size", "1", "--plan", import.meta.filename], "command.test.ts"],
    [[...db, "--colour"], "Unknown option"],
  ])("%j", async (args, reason) => {
    const { code, out, log } = await run(...args);
    expect(log).toContain(reason);
    expect(code).toBe(2);
    expect(out).toEqual([]);
  });

  test("for a database or table that does not exist", async () => {
    const world = ["--world", "whale", "--size", "1"];
    expect(await run("--db", "gp_nothing", ...world)).toMatchObject({ code: 2, log: "There is no database gp_nothing" });
    expect(await run(...db, ...world, "--root", "ghosts")).toMatchObject({ code: 2, log: "There is no table ghosts" });
    const plan = path.join(root, "ghosts.json");
    await writeFile(plan, JSON.stringify({ version: 1, source: "rules", root: "ghosts", tables: [] }));
    expect(await run(...db, ...world, "--plan", plan)).toMatchObject({ code: 2, log: "The plan's root ghosts does not exist" });
  });
});

test("any other failure is exit code 1", async () => {
  const { code, log } = await run("--db", "gp_src_teams", "--world", "whale", "--size", "1", "--customer", "nobody", "--out", path.join(root, "x"));
  expect(log).toContain("Team has no row nobody");
  expect(code).toBe(1);
});

test("--all means four shapes at four sizes, and each awkward variant once", () => {
  const names = everyWorld(false).map(({ world, size, special }) => `${world}/${size}/${special ?? "base"}`);
  expect(names).toHaveLength(4 * 4 + 6);
  expect(new Set(names).size).toBe(names.length);
  expect(names).toContain("whale/200/base");
  expect(names).toContain("awkward/1/ties");
  expect(everyWorld(true)).toContainEqual({ world: "profile", size: 100, special: null });
});
