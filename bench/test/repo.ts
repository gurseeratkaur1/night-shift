import { execFile } from "node:child_process";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { BENCH } from "./orders-app.ts";

/** Fixed, so that the same files always give the same commit, and measurements of an earlier run are found again. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "bench", GIT_AUTHOR_EMAIL: "bench@example.com", GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "bench", GIT_COMMITTER_EMAIL: "bench@example.com", GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_CONFIG_GLOBAL: path.join(BENCH, "no-such-file"), GIT_CONFIG_NOSYSTEM: "1",
};

/** Makes a Git repository of the bench app in `folder`, which is replaced, and returns its commit. */
export async function createRepo(folder: string): Promise<string> {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await mkdir(path.dirname(folder), { recursive: true });
  await cp(path.join(BENCH, "apps/orders"), folder, { recursive: true, filter: (file) => path.basename(file) !== "node_modules" });
  await git(folder, "init", "--quiet", "--initial-branch=main");
  return commitAll(folder, "Orders API");
}

/** Commits a repaired version on top of the current one, and returns it. */
export async function commitRepair(folder: string, patch: string): Promise<string> {
  await git(folder, "apply", path.join(BENCH, "repairs", patch));
  return commitAll(folder, patch);
}

async function commitAll(folder: string, message: string): Promise<string> {
  await git(folder, "-c", "core.autocrlf=false", "add", "--all");
  await git(folder, "commit", "--quiet", "-m", message);
  return (await git(folder, "rev-parse", "HEAD")).trim();
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)("git", args, { cwd, env: { ...process.env, ...IDENTITY }, windowsHide: true });
  return stdout;
}
