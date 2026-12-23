import path from "node:path";
import type { Producer, Server } from "./workspace.ts";

/** The request cannot be answered, however often it is tried. */
export class InvalidRequest extends Error {}

export const PRODUCER: Producer = { name: "gp-skeptic", version: "0.1.0", simulation: false };

/** Datasets, checkouts and measurements. All of it can be made again. */
export const RUNS_FOLDER = path.resolve(import.meta.dirname, "../../../runs");

/** What one call works with. */
export interface Context {
  server: Server;
  /** Kept from call to call. */
  folder: string;
  /** The run folder of the caller. Paths in our answers are relative to it. */
  runFolder: string;
  log: (line: string) => void;
  /** Aborts shortly before GP_DEADLINE. */
  signal: AbortSignal | undefined;
}
