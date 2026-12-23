import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { runCommand } from "./command.ts";
import { TargetConfig } from "./target.ts";

const INSTALL_TIMEOUT_MS = 600_000;

/** The repository has no such commit, or the commit has no usable gp.target.json. */
export class UnknownCommit extends Error {}

/** The config at this commit, or the file that GP_TARGET_CONFIG names. `repoPath` may be a bare repository. */
export async function readTargetConfig(repoPath: string, commit: string): Promise<TargetConfig> {
  await assertCommit(repoPath, commit);
  const file = process.env["GP_TARGET_CONFIG"];
  if (file) return parseConfig(file, await readFile(file, "utf8"));
  const text = await git(repoPath, "show", `${commit}:gp.target.json`).catch(() => {
    throw new UnknownCommit(`${commit} has no gp.target.json. GP_TARGET_CONFIG can name another file`);
  });
  return parseConfig(`gp.target.json of ${commit}`, text);
}

function parseConfig(name: string, text: string): TargetConfig {
  try {
    return TargetConfig.parse(JSON.parse(text));
  } catch (error) {
    throw new UnknownCommit(`${name} is not valid: ${(error as Error).message}`);
  }
}

export async function assertCommit(repoPath: string, commit: string): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new UnknownCommit(`${JSON.stringify(commit)} is not a full commit ID`);
  await git(repoPath, "cat-file", "-e", `${commit}^{commit}`).catch(() => {
    throw new UnknownCommit(`${repoPath} has no commit ${commit}`);
  });
}

/**
 * The files of one commit with their packages installed, in a folder of ours below `root`. Later calls reuse it.
 * Nothing is written to `repoPath`. Only its objects are read.
 */
export async function checkOut(root: string, repoPath: string, commit: string, config: TargetConfig): Promise<string> {
  await assertCommit(repoPath, commit);
  const folder = path.join(root, commit);
  const app = path.join(folder, "app");
  const ready = path.join(folder, "ready"); // Written last, so a folder that has it is complete.
  if (await access(ready).then(() => true, () => false)) return app;

  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await mkdir(app, { recursive: true });
  await git(app, "init", "--quiet");
  // What `git clone --shared` does, without the shell that a clone starts.
  const objects = (await git(repoPath, "rev-parse", "--git-path", "objects")).trim();
  await writeFile(path.join(app, ".git/objects/info/alternates"), `${path.resolve(repoPath, objects).replaceAll("\\", "/")}\n`);
  await git(app, "-c", "core.autocrlf=false", "-c", "core.longpaths=true", "checkout", "--quiet", "--detach", commit);
  await runCommand(config.install, { cwd: app, timeoutMs: INSTALL_TIMEOUT_MS });
  await writeFile(ready, "");
  return app;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  // Variables such as GIT_DIR would point Git at another repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_")));
  const { stdout } = await promisify(execFile)("git", args, { cwd, env, windowsHide: true, maxBuffer: 1 << 26 });
  return stdout;
}
