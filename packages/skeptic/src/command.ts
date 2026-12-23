import path from "node:path";
import { text } from "node:stream/consumers";
import { InvalidRequest, RUNS_FOLDER, type Context } from "./context.ts";
import { prepare } from "./prepare.ts";
import { rank } from "./rank.ts";
import { PrepareRequest, RankRequest, startServer, takeLock, UnknownCommit, type Server } from "./workspace.ts";

/** Kept free before GP_DEADLINE, to stop the app and Postgres and to write the answer. */
const STOPPING_MS = 5000;

const COMMANDS: Record<string, (message: unknown) => (context: Context) => Promise<object>> = {
  prepare: (message) => {
    const request = parse(PrepareRequest, message);
    return (context) => prepare(request, context);
  },
  rank: (message) => {
    const request = parse(RankRequest, message);
    return (context) => rank(request, context);
  },
};

export interface CommandOptions {
  read?: () => Promise<string>;
  print?: (line: string) => void;
  log?: (line: string) => void;
  start?: () => Promise<Server>;
  /** Where datasets and measurements are kept. */
  folder?: string;
}

/** Runs one gp-skeptic command: a message in, a message out. Returns 0, 2 for an invalid request, or 1. */
export async function main(args: string[], options: CommandOptions = {}): Promise<number> {
  const print = options.print ?? ((line) => process.stdout.write(`${line}\n`));
  const log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  const folder = options.folder ?? RUNS_FOLDER;
  try {
    const command = COMMANDS[args[0] ?? ""];
    if (command === undefined || args.length !== 1) {
      throw new InvalidRequest(`Usage: gp-skeptic ${Object.keys(COMMANDS).join(" | ")}, with one JSON message on stdin`);
    }
    const signal = deadlineSignal();
    const run = command(readMessage(await (options.read ?? (() => text(process.stdin)))()));
    // Held for the whole command: starting Postgres on a folder stops a server that already runs there.
    const release = await takeLock(path.join(folder, ".measure.lock"), { signal, log });
    let answer: object;
    try {
      const server = await (options.start ?? startServer)();
      try {
        await server.dropLeftovers("gp_run_");
        const runFolder = path.resolve(process.env["GP_RUN_DIR"] || path.join(folder, "local"));
        answer = await run({ server, folder, runFolder, log, signal });
      } finally {
        await server.stop();
      }
    } finally {
      await release();
    }
    print(JSON.stringify(answer));
    return 0;
  } catch (error) {
    log((error as Error).message);
    return error instanceof InvalidRequest || error instanceof UnknownCommit ? 2 : 1;
  }
}

function readMessage(input: string): unknown {
  try {
    return JSON.parse(input);
  } catch (error) {
    throw new InvalidRequest(`The message is not JSON: ${(error as Error).message}`);
  }
}

function parse<T>(schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: Error } }, message: unknown): T {
  const parsed = schema.safeParse(message);
  if (!parsed.success) throw new InvalidRequest(`The message is not valid: ${parsed.error.message}`);
  return parsed.data;
}

function deadlineSignal(): AbortSignal | undefined {
  const text = process.env["GP_DEADLINE"];
  if (!text) return undefined;
  const deadline = Date.parse(text);
  if (Number.isNaN(deadline)) throw new Error(`GP_DEADLINE is not a time: ${text}`);
  return AbortSignal.timeout(Math.max(0, deadline - Date.now() - STOPPING_MS));
}
