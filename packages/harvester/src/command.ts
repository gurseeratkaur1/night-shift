import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

type Command = readonly [string, ...string[]];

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
