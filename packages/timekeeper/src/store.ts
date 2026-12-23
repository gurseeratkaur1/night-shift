import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import type { Counts, Statement } from "./plans.ts";
import { Measurement, type Special, type World } from "./workspace.ts";

/** What the counting pass found. It is saved first, so that a later kill does not lose it. */
export interface Counted extends Counts {
  status: number;
  fingerprint: string;
  /** Statements that the app ran without any request. They are not part of the counts. */
  background: string[];
}

export interface Saved {
  /** Null when the request did not answer in time. Nothing is then known about its answer. */
  measurement: Measurement | null;
  status: number | null;
  problem: string | null;
  runs: number[];
  background: string[];
}

export interface MeasuredThing {
  commit: string;
  request: string;
  world: World;
  size: number;
  special: Special | null;
  datasetVersion: string;
  settingsHash: string;
}

export function measurementId(thing: MeasuredThing): string {
  const { commit, request, world, size, special, datasetVersion, settingsHash } = thing;
  return `m_${hash16([commit, request, world, size, special ?? "base", datasetVersion, settingsHash])}`;
}

export function hash16(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);
}

/** Finished measurements, with their answers and plans. Every file appears whole or not at all. */
export class MeasurementStore {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = folder;
  }

  async saved(id: string): Promise<Saved | undefined> {
    const saved = await this.#readJson<Saved>("measurements", `${id}.json`);
    if (saved !== undefined && saved.measurement !== null) Measurement.parse(saved.measurement);
    return saved;
  }

  async save(id: string, saved: Saved): Promise<void> {
    await this.#write("measurements", `${id}.json`, JSON.stringify(saved));
  }

  async counted(id: string): Promise<Counted | undefined> {
    return this.#readJson<Counted>("counts", `${id}.json`);
  }

  /** `answer` is the normalised answer as text. */
  async saveCounted(id: string, counted: Counted, answer: string, statements: Statement[]): Promise<void> {
    await this.#write("answers", `${id}.json.gz`, await promisify(gzip)(answer, { level: 1 }));
    await this.#write("plans", `${id}.json`, JSON.stringify(statements, null, 1));
    await this.#write("counts", `${id}.json`, JSON.stringify(counted)); // Last, because it stands for all three.
  }

  async answer(id: string): Promise<unknown> {
    const text = await promisify(gunzip)(await readFile(path.join(this.#folder, "answers", `${id}.json.gz`)));
    return JSON.parse(text.toString("utf8"));
  }

  /** The file with the statements of the counting pass and their plans. */
  plansFile(id: string): string {
    return path.join(this.#folder, "plans", `${id}.json`);
  }

  async #readJson<T>(folder: string, name: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(path.join(this.#folder, folder, name), "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async #write(folder: string, name: string, content: string | Buffer): Promise<void> {
    await mkdir(path.join(this.#folder, folder), { recursive: true });
    await writeWhole(path.join(this.#folder, folder, name), content);
  }
}

/** A kill in the middle leaves the old file, or none. */
export async function writeWhole(file: string, content: string | Buffer): Promise<void> {
  await writeFile(`${file}.tmp`, content);
  await rename(`${file}.tmp`, file);
}
