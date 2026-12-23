import { execFile, spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

type Command = readonly [string, ...string[]];

const OUTPUT_KEPT = 4000;
const STOP_TIMEOUT_MS = 5000;

/** A command of the target app and all that it starts. Its output never reaches our own stdout. */
export class ManagedProcess {
  readonly #child: ChildProcess;
  readonly #closed: Promise<unknown>;
  #output = "";
  #error: Error | undefined;

  constructor(command: Command, options: { cwd: string; env?: Record<string, string> | undefined }) {
    this.#child = spawnCommand(command, {
      cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32", // A group of its own, so that it can be stopped as a whole.
    });
    for (const stream of [this.#child.stdout!, this.#child.stderr!]) {
      stream.setEncoding("utf8").on("data", (text: string) => { this.#output = (this.#output + text).slice(-OUTPUT_KEPT); });
    }
    this.#closed = new Promise((resolve) => {
      this.#child.once("close", resolve);
      this.#child.once("error", (error) => { this.#error = error; resolve(undefined); });
    });
  }

  /** The last lines that it printed. */
  get output(): string {
    return this.#error?.message ?? this.#output;
  }

  get ended(): boolean {
    return this.#error !== undefined || this.#child.exitCode !== null || this.#child.signalCode !== null;
  }

  /** Waits for its end, and returns its exit code. */
  async wait(): Promise<number | null> {
    await this.#closed;
    return this.#child.exitCode;
  }

  /** Stops it with every process that it started. */
  async stop(): Promise<void> {
    if (this.ended || this.#child.pid === undefined) return;
    const exited = once(this.#child, "exit");
    if (process.platform === "win32") {
      await killTree(this.#child.pid);
      if (!this.ended) this.#child.kill();
      await exited;
    } else {
      const group = -this.#child.pid;
      signalGroup(group, "SIGTERM");
      const timer = setTimeout(() => signalGroup(group, "SIGKILL"), STOP_TIMEOUT_MS);
      await exited;
      clearTimeout(timer);
      signalGroup(group, "SIGKILL");
    }
    // A process that got away could hold the pipes open for ever.
    this.#child.stdout!.destroy();
    this.#child.stderr!.destroy();
    await this.#closed;
  }
}

let treeCanBeKilled = true;

/**
 * Killing cmd.exe alone would leave the app running, so Windows has to end the whole tree.
 * In a sandbox without access to process lists, taskkill hangs. It is then not tried again.
 */
async function killTree(pid: number): Promise<void> {
  if (!treeCanBeKilled) return;
  await promisify(execFile)("taskkill", ["/pid", String(pid), "/t", "/f"], { windowsHide: true, timeout: STOP_TIMEOUT_MS })
    .catch((error: { killed?: boolean }) => { treeCanBeKilled = !error.killed; });
}

function signalGroup(group: number, signal: NodeJS.Signals): void {
  try {
    process.kill(group, signal);
  } catch {
    // The group has already ended.
  }
}

/** Runs a command to its end, and returns the last lines that it printed. Throws unless it exits with 0. */
export async function runCommand(
  command: Command, options: { cwd: string; env?: Record<string, string>; timeoutMs: number },
): Promise<string> {
  const child = new ManagedProcess(command, options);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; void child.stop(); }, options.timeoutMs);
  const code = await child.wait();
  clearTimeout(timer);
  if (timedOut) throw new Error(`${command.join(" ")} did not finish in ${options.timeoutMs} ms\n${child.output}`);
  if (code !== 0) throw new Error(`${command.join(" ")} ended with ${code}\n${child.output}`);
  return child.output;
}

/**
 * Starts a command of `gp.target.json`. Its arguments reach the program unchanged.
 * On Windows, npm and pnpm are `.cmd` files, and only cmd.exe can run those.
 */
export function spawnCommand(command: Command, options: SpawnOptions = {}): ChildProcess {
  const [program, ...args] = command;
  const settings = { ...options, windowsHide: true };
  if (process.platform !== "win32") return spawn(program, args, settings);

  const cwd = options.cwd === undefined ? process.cwd() : options.cwd.toString();
  const file = findProgram(program, cwd, options.env ?? process.env);
  if (file === undefined || !/\.(cmd|bat)$/i.test(file)) return spawn(file ?? program, args, settings);
  const line = [escapeForCmd(file), ...args.map((arg) => escapeForCmd(quoteArgument(arg), 2))].join(" ");
  return spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...settings, windowsVerbatimArguments: true });
}

/** The file that Windows would run. The search order is the one of PATHEXT, limited to what we can start. */
function findProgram(program: string, cwd: string, env: NodeJS.ProcessEnv): string | undefined {
  const extensions = path.extname(program) === "" ? [".exe", ".cmd", ".bat"] : [""];
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH");
  const searched = pathKey === undefined ? "" : env[pathKey] ?? "";
  const folders = /[\\/]/.test(program) ? [cwd] : searched.split(";").filter((folder) => folder !== "");
  for (const folder of folders) {
    for (const extension of extensions) {
      const file = path.resolve(folder, program + extension);
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

/** Quotes one argument the way Windows programs split their command line. */
function quoteArgument(arg: string): string {
  if (/[\r\n\0]/.test(arg)) throw new Error("An argument for a .cmd file cannot contain a line break");
  const escaped = arg.replace(/(\\*)"/g, String.raw`$1$1\"`).replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

/** cmd.exe reads the line once, and the .cmd file passes its arguments on through a second reading. */
function escapeForCmd(text: string, readings = 1): string {
  let escaped = text;
  for (let reading = 0; reading < readings; reading++) escaped = escaped.replace(/[()\][%!^"`<>&|;, *?]/g, "^$&");
  return escaped;
}
