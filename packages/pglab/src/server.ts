import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { startCluster } from "./cluster.ts";
import { assertLoopback, assertOurDatabase, quoteIdent } from "./names.ts";
import { readPlans, type CapturedPlan } from "./plans.ts";

const DEFAULT_FOLDER = path.resolve(import.meta.dirname, "../../../.cache/pglab");

/** What the plan asks auto_explain for in the counting pass. */
const CAPTURE_SETTINGS = {
  log_analyze: "on",
  log_timing: "off",
  log_buffers: "on",
  log_format: "json",
  log_min_duration: "0",
};

export type Client = pg.Client;

export interface DatabaseInfo {
  name: string;
  bytes: number;
  comment: string | null;
}

export interface StartOptions {
  /** Holds the data folder, the password and the logs. One running server per folder. */
  folder?: string;
  /** Use this server instead of starting one. The default is GP_DATABASE_URL. */
  databaseUrl?: string;
}

/**
 * Starts our Postgres, or connects to the one in GP_DATABASE_URL, and drops half-built databases.
 * Starting on a folder that already has a running server restarts it.
 */
export async function startServer(options: StartOptions = {}): Promise<Server> {
  const external = options.databaseUrl ?? process.env["GP_DATABASE_URL"];
  if (external !== undefined && external !== "") {
    const url = new URL(external);
    assertLoopback(url);
    return prepare(url, () => Promise.resolve());
  }
  const cluster = await startCluster(options.folder ?? DEFAULT_FOLDER);
  return prepare(new URL(cluster.url), cluster.stop);
}

async function prepare(url: URL, stop: () => Promise<void>): Promise<Server> {
  try {
    const settingsHash = await withClient(url, hashSettings);
    const server = new Server(url, settingsHash, stop);
    await server.dropLeftovers();
    return server;
  } catch (error) {
    await stop();
    throw error;
  }
}

export class Server {
  /** Postgres version, settings and machine. Timings compare only when this is equal. */
  readonly settingsHash: string;
  readonly #url: URL;
  readonly #stop: () => Promise<void>;
  /** Where each database's captured plans begin in the server log, and where takePlans continues. */
  readonly #captures = new Map<string, { file: string; offset: number; next: number }>();

  constructor(url: URL, settingsHash: string, stop: () => Promise<void>) {
    this.#url = url;
    this.settingsHash = settingsHash;
    this.#stop = stop;
  }

  /** The connection URL of one of our databases, for an app under test. */
  url(dbName: string): string {
    assertOurDatabase(dbName);
    const url = new URL(this.#url);
    url.pathname = `/${dbName}`;
    return url.href;
  }

  /** The caller ends the client. */
  async connect(dbName: string): Promise<pg.Client> {
    return openClient(this.url(dbName));
  }

  async createDatabase(name: string): Promise<void> {
    assertOurDatabase(name);
    await this.#admin(`CREATE DATABASE ${quoteIdent(name)}`);
  }

  async copyTemplate(template: string, name: string): Promise<void> {
    assertOurDatabase(template);
    assertOurDatabase(name);
    await this.#admin(
      `CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)} STRATEGY wal_log`,
    );
  }

  async dropDatabase(name: string): Promise<void> {
    assertOurDatabase(name);
    this.#captures.delete(name);
    await this.#admin(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
  }

  async renameDatabase(from: string, to: string): Promise<void> {
    assertOurDatabase(from);
    assertOurDatabase(to);
    await this.#admin(`ALTER DATABASE ${quoteIdent(from)} RENAME TO ${quoteIdent(to)}`);
  }

  /** A comment stays with its database when it is renamed, and is not copied with a template. */
  async commentDatabase(name: string, comment: string): Promise<void> {
    assertOurDatabase(name);
    await this.#admin(`COMMENT ON DATABASE ${quoteIdent(name)} IS ${pg.escapeLiteral(comment)}`);
  }

  /** All of our databases on this server. */
  async databases(): Promise<DatabaseInfo[]> {
    return withClient(this.#url, async (client) => {
      const { rows } = await client.query<DatabaseInfo>(`
        SELECT datname AS name, pg_database_size(oid)::float8 AS bytes,
               shobj_description(oid, 'pg_database') AS comment
        FROM pg_database WHERE starts_with(datname, 'gp_') ORDER BY datname`);
      return rows;
    });
  }

  /** Where the server keeps its files. It is always on this machine. */
  async dataDirectory(): Promise<string> {
    return withClient(this.#url, async (client) => {
      const { rows } = await client.query<{ data_directory: string }>("SHOW data_directory");
      return rows[0]!.data_directory;
    });
  }

  /** Applies to connections opened afterwards, so restart the app after switching. */
  async captureStatements(dbName: string, on: boolean): Promise<void> {
    assertOurDatabase(dbName);
    const database = quoteIdent(dbName);
    await withClient(this.#url, async (client) => {
      if (on) {
        const { file, offset } = await logEnd(client);
        this.#captures.set(dbName, { file, offset, next: offset });
      }
      for (const [name, value] of Object.entries(CAPTURE_SETTINGS)) {
        await client.query(
          `ALTER DATABASE ${database} ${on ? `SET auto_explain.${name} = '${value}'` : `RESET auto_explain.${name}`}`,
        );
      }
    });
  }

  /** Every plan logged for this database since captureStatements was last switched on. */
  async capturedPlans(dbName: string): Promise<CapturedPlan[]> {
    const { file, offset } = this.#capture(dbName);
    const plans: CapturedPlan[] = [];
    await readPlans({ file, offset }, dbName, await this.#mark(), (plan) => plans.push(plan));
    return plans;
  }

  /** Visits every plan logged since the last call, or since captureStatements was last switched on. */
  async takePlans(dbName: string, visit: (plan: CapturedPlan) => void): Promise<void> {
    const capture = this.#capture(dbName);
    capture.next = await readPlans({ file: capture.file, offset: capture.next }, dbName, await this.#mark(), visit);
  }

  #capture(dbName: string): { file: string; offset: number; next: number } {
    const capture = this.#captures.get(dbName);
    if (capture === undefined) throw new Error(`Statements of ${dbName} were not captured`);
    return capture;
  }

  /** Statements that have finished are in the log before a marker written now. */
  async #mark(): Promise<string> {
    const marker = `gp-marker-${randomUUID()}`;
    await this.#admin(`DO $$ BEGIN RAISE LOG '${marker}'; END $$`);
    return marker;
  }

  /** Empties shared_buffers, so that every timing starts from the same state. */
  async emptyCache(): Promise<void> {
    await withClient(this.#url, async (client) => {
      await client.query("CREATE EXTENSION IF NOT EXISTS pg_buffercache");
      await client.query("CHECKPOINT");
      await client.query("SELECT pg_buffercache_evict_all()");
    });
  }

  /** Ends every connection to this database, also those whose statement still runs. */
  async disconnect(dbName: string): Promise<void> {
    assertOurDatabase(dbName);
    await withClient(this.#url, (client) =>
      client.query("SELECT pg_terminate_backend(pid, 10000) FROM pg_stat_activity WHERE datname = $1", [dbName]));
  }

  /** Drops the databases that a killed command left behind. The default is half-finished builds. */
  async dropLeftovers(prefix = "gp_build_"): Promise<void> {
    assertOurDatabase(`${prefix}x`);
    for (const { name } of await this.databases()) {
      if (name.startsWith(prefix)) await this.dropDatabase(name);
    }
  }

  /** Stops the server if startServer started it. */
  async stop(): Promise<void> {
    await this.#stop();
  }

  async #admin(sql: string): Promise<void> {
    await withClient(this.#url, (client) => client.query(sql));
  }
}

async function openClient(connectionString: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString });
  // Without a listener, a stopped server would crash this process. The next query still fails.
  client.on("error", () => undefined);
  await client.connect();
  return client;
}

async function withClient<T>(url: URL, use: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = await openClient(url.href);
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

async function logEnd(client: pg.Client): Promise<{ file: string; offset: number }> {
  const { rows } = await client.query<{ folder: string; file: string | null }>(
    "SELECT current_setting('data_directory') AS folder, pg_current_logfile('jsonlog') AS file",
  );
  const row = rows[0];
  if (!row?.file) {
    throw new Error("This server writes no JSON log. Set logging_collector=on and log_destination=jsonlog");
  }
  const file = path.resolve(row.folder, row.file);
  return { file, offset: (await stat(file)).size };
}

async function hashSettings(client: pg.Client): Promise<string> {
  const { rows } = await client.query<{ name: string; setting: string }>(`
    SELECT name, setting FROM pg_settings
    WHERE category LIKE 'Query Tuning%' OR category LIKE 'Resource Usage%'
       OR name IN ('server_version', 'autovacuum', 'fsync', 'synchronous_commit', 'full_page_writes',
                   'wal_level', 'max_wal_size', 'shared_preload_libraries')
    ORDER BY name`);
  const machine = [process.platform, process.arch, os.cpus()[0]?.model, os.cpus().length, os.totalmem()];
  const hash = createHash("sha256").update(JSON.stringify([rows, machine])).digest("hex");
  return `s_${hash.slice(0, 16)}`;
}
