import { open } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const CHUNK_BYTES = 1 << 20;
const LOG_TIMEOUT_MS = 30_000;

/** One statement that auto_explain logged. */
export interface CapturedPlan {
  pid: number;
  applicationName: string;
  /** The JSON object that auto_explain wrote: "Query Text", "Plan" and so on. */
  explain: Record<string, unknown>;
}

interface LogEntry {
  pid: number;
  dbname?: string;
  application_name?: string;
  message?: string;
}

/**
 * Visits the plans of one database that the log holds between `offset` and the entry `marker`.
 * It waits for the marker, and returns the offset behind it. One request can log hundreds of thousands of plans, so
 * the log is read in pieces and never held as a whole.
 */
export async function readPlans(
  log: { file: string; offset: number }, dbName: string, marker: string, visit: (plan: CapturedPlan) => void,
): Promise<number> {
  const handle = await open(log.file, "r");
  try {
    const chunk = Buffer.alloc(CHUNK_BYTES);
    let rest = Buffer.alloc(0);
    let position = log.offset;
    let deadline = Date.now() + LOG_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      if (bytesRead === 0) {
        await sleep(20);
        continue;
      }
      position += bytesRead;
      deadline = Date.now() + LOG_TIMEOUT_MS;
      rest = Buffer.concat([rest, chunk.subarray(0, bytesRead)]);
      let start = 0;
      for (let end = rest.indexOf(10); end !== -1; end = rest.indexOf(10, start)) {
        const line = rest.toString("utf8", start, end).trim();
        start = end + 1;
        if (line === "") continue;
        const entry = JSON.parse(line) as LogEntry;
        if (entry.message === marker) return position - rest.length + start;
        const plan = planOf(dbName, entry);
        if (plan !== undefined) visit(plan);
      }
      rest = rest.subarray(start);
    }
    throw new Error(`The server log ${log.file} did not receive our marker in ${LOG_TIMEOUT_MS} ms`);
  } finally {
    await handle.close();
  }
}

function planOf(dbName: string, entry: LogEntry): CapturedPlan | undefined {
  if (entry.dbname !== dbName) return undefined;
  const plan = /^duration: \S+ ms {2}plan:\s+(\{[^]*)$/.exec(entry.message ?? "")?.[1];
  if (plan === undefined) return undefined;
  return {
    pid: entry.pid,
    applicationName: entry.application_name ?? "",
    explain: JSON.parse(plan) as Record<string, unknown>,
  };
}
