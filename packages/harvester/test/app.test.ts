import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { checkOut, readTargetConfig, runCommand, startApp, UnknownCommit, type TargetConfig } from "../src/index.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const CONFIG: TargetConfig = {
  install: ["node", "install.js"], migrate: ["node", "-v"], start: ["node", "server.js"], test: ["node", "-v"],
  env: { databaseUrl: "DB", port: "PORT", baseUrl: "BASE" }, healthPath: "/health",
};
const FILES = {
  "gp.target.json": JSON.stringify(CONFIG),
  "install.js": `const fs = require("fs"); fs.appendFileSync("installed", "x");`,
  "server.js": `console.log("starting");
    require("http").createServer((q, s) => s.end(process.env.DB)).listen(process.env.PORT, "127.0.0.1");`,
};

let root: string;
let repo: string;
let first: string;
let broken: string;
beforeAll(async () => {
  vi.stubEnv("GP_TARGET_CONFIG", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-app-"));
  repo = path.join(root, "repo");
  await mkdir(repo);
  await git("init", "--quiet");
  for (const [name, text] of Object.entries(FILES)) await writeFile(path.join(repo, name), text);
  first = await commit();
  await writeFile(path.join(repo, "gp.target.json"), "{}");
  await writeFile(path.join(repo, "server.js"), `console.log("no port for me"); process.exit(3);`);
  broken = await commit();
});
afterEach(() => { vi.stubEnv("GP_TARGET_CONFIG", undefined); });
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

async function git(...args: string[]): Promise<string> {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false"];
  return (await promisify(execFile)("git", [...identity, ...args], { cwd: repo })).stdout.trim();
}

async function commit(): Promise<string> {
  await git("add", "--all");
  await git("commit", "--quiet", "-m", "x");
  return git("rev-parse", "HEAD");
}

describe("readTargetConfig", () => {
  test("reads the config at the commit, not in the working folder", async () => {
    expect(await readTargetConfig(repo, first)).toEqual(CONFIG);
    await expect(readTargetConfig(repo, broken)).rejects.toThrow(`gp.target.json of ${broken} is not valid`);
  });

  test("GP_TARGET_CONFIG names another file", async () => {
    const file = path.join(root, "other.json");
    await writeFile(file, JSON.stringify({ ...CONFIG, healthPath: "/up" }));
    vi.stubEnv("GP_TARGET_CONFIG", file);
    expect(await readTargetConfig(repo, broken)).toMatchObject({ healthPath: "/up" });
  });

  test.each(["main", "--help", "0".repeat(40)])("refuses the commit %s", async (name) => {
    await expect(readTargetConfig(repo, name)).rejects.toThrow(UnknownCommit);
  });
});

describe("checkOut", () => {
  test("installs once, and writes nothing to the repository", async () => {
    const before = (await stat(path.join(repo, ".git"))).mtimeMs;
    const app = await checkOut(path.join(root, "checkouts"), repo, first, CONFIG);
    expect(await checkOut(path.join(root, "checkouts"), repo, first, CONFIG)).toBe(app);
    expect(await readFile(path.join(app, "installed"), "utf8")).toBe("x");
    expect(await readFile(path.join(app, "server.js"), "utf8")).toBe(FILES["server.js"]);
    expect((await stat(path.join(repo, ".git"))).mtimeMs).toBe(before);
    expect(await git("worktree", "list")).not.toContain("checkouts");
  });

  test("starts over after a kill in the middle", async () => {
    const app = await checkOut(path.join(root, "again"), repo, first, CONFIG);
    await rm(path.join(app, "..", "ready"));
    await writeFile(path.join(app, "half"), "");
    await checkOut(path.join(root, "again"), repo, first, CONFIG);
    await expect(access(path.join(app, "half"))).rejects.toThrow("ENOENT");
    expect(await readFile(path.join(app, "installed"), "utf8")).toBe("x");
  });

  test("works from a bare repository", async () => {
    const bare = path.join(root, "bare.git");
    await mkdir(bare);
    await promisify(execFile)("git", ["init", "--quiet", "--bare"], { cwd: bare });
    await writeFile(path.join(bare, "objects/info/alternates"), `${path.join(repo, ".git/objects").replaceAll("\\", "/")}\n`);
    const app = await checkOut(path.join(root, "from-bare"), bare, first, CONFIG);
    expect(await readFile(path.join(app, "server.js"), "utf8")).toBe(FILES["server.js"]);
  });
});

describe("startApp", () => {
  test("passes the database and the port, and stops the app", async () => {
    const app = await checkOut(path.join(root, "checkouts"), repo, first, CONFIG);
    const running = await startApp(app, CONFIG, "postgres://db");
    expect(await (await fetch(running.baseUrl)).text()).toBe("postgres://db");
    await running.stop();
    await running.stop(); // Stopping twice is harmless.
    await expect(fetch(running.baseUrl)).rejects.toThrow();
  });

  test("shows what an app printed that does not start", async () => {
    const app = await checkOut(path.join(root, "checkouts"), repo, broken, CONFIG);
    await expect(startApp(app, CONFIG, "")).rejects.toThrow(/did not start: node server.js\nno port for me/);
  });
});

describe("runCommand", () => {
  test("returns the output, or shows it with the failure", async () => {
    const options = { cwd: root, timeoutMs: 30_000, env: { WORD: "hello" } };
    expect(await runCommand(["node", "-p", "process.env.WORD"], options)).toBe("hello\n");
    await expect(runCommand(["node", "-e", "console.error('bad'); process.exit(4)"], options)).rejects.toThrow(/ended with 4\nbad/);
    await expect(runCommand(["gp-no-such-program"], options)).rejects.toThrow("ENOENT");
  });

  test("stops a command that takes too long", async () => {
    await expect(runCommand(["node", "-e", "setInterval(() => 0, 1000)"], { cwd: root, timeoutMs: 500 }))
      .rejects.toThrow("did not finish in 500 ms");
  });
});
