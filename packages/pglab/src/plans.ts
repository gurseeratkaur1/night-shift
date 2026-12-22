import { open } from "node:fs/promises";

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

/** Reads the whole lines that the log gained since `offset`. */
export async function readLog(file: string, offset: number): Promise<LogEntry[]> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.max(0, size - offset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const text = buffer.toString("utf8", 0, bytesRead);
    return text.slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as LogEntry);
  } finally {
    await handle.close();
  }
}

export function plansOf(dbName: string, entries: LogEntry[]): CapturedPlan[] {
  return entries.flatMap((entry) => {
    const plan = /^duration: \S+ ms {2}plan:\s+(\{[^]*)$/.exec(entry.message ?? "")?.[1];
    if (entry.dbname !== dbName || plan === undefined) return [];
    return [{
      pid: entry.pid,
      applicationName: entry.application_name ?? "",
      explain: JSON.parse(plan) as Record<string, unknown>,
    }];
  });
}
