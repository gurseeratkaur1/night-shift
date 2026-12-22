import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const HEARTBEAT_MS = 5000;
/** A process ID can by now belong to another program, so a lock must also have been touched lately. */
const STALE_MS = 120_000;
const POLL_MS = 250;

export interface LockOptions {
  signal?: AbortSignal | undefined;
  log?: ((line: string) => void) | undefined;
}

/** Waits for the lock file and takes it. Only one of our commands may measure at a time. Returns how to give it back. */
export async function takeLock(file: string, options: LockOptions = {}): Promise<() => Promise<void>> {
  await mkdir(path.dirname(file), { recursive: true });
  const content = JSON.stringify({ pid: process.pid, token: randomUUID() });
  let announced = false;
  for (;;) {
    if (await create(file, content)) break;
    options.signal?.throwIfAborted();
    const stale = await staleContent(file);
    if (stale !== undefined) {
      await removeStale(file, stale);
      continue;
    }
    if (!announced) options.log?.(`Waiting for another command that holds ${file}`);
    announced = true;
    await sleep(POLL_MS, undefined, options.signal && { signal: options.signal });
  }
  const heartbeat = setInterval(() => {
    const now = new Date();
    utimes(file, now, now).catch(() => undefined);
  }, HEARTBEAT_MS);
  heartbeat.unref();
  return async () => {
    clearInterval(heartbeat);
    if (await readFile(file, "utf8").catch(() => "") === content) await rm(file, { force: true });
  };
}

async function create(file: string, content: string): Promise<boolean> {
  try {
    await writeFile(file, content, { flag: "wx" });
    return true;
  } catch (error) {
    // Windows reports EPERM while another process is deleting the file.
    if (["EEXIST", "EPERM", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

/** The content of the lock if its owner is gone, or undefined while it is held. */
async function staleContent(file: string): Promise<string | undefined> {
  try {
    const content = await readFile(file, "utf8");
    if (Date.now() - (await stat(file)).mtimeMs > STALE_MS) return content;
    // A lock that is being written is still empty. It counts as held until it is too old.
    const pid = /"pid":(\d+)/.exec(content)?.[1];
    return pid === undefined || isAlive(Number(pid)) ? undefined : content;
  } catch {
    return undefined; // It was given back in the meantime.
  }
}

/** Two commands may find the same stale lock. The second one must not remove the lock that the first one just took. */
async function removeStale(file: string, stale: string): Promise<void> {
  if (await readFile(file, "utf8").catch(() => undefined) !== stale) return;
  const aside = `${file}.${randomUUID()}`;
  await rename(file, aside).catch(() => undefined);
  await rm(aside, { force: true });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
