import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  assertRoom, buildWorld, hashContent, readSchema, rulesPlan, WorldRejected, type WorldRequest,
} from "../src/index.ts";
import { ANALYTICS, HOPELESS, TEAMS } from "./schemas.ts";
import { createSource, recheckRules, startServer, withClient, type Server } from "./setup.ts";

const TIMEOUT = 180_000;
vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

let root: string;
let server: Server;
beforeAll(async () => {
  vi.stubEnv("GP_DATABASE_URL", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-grower-"));
  server = await startServer({ folder: path.join(root, "main") });
  await createSource(server, "gp_src_teams", TEAMS);
  await createSource(server, "gp_src_hopeless", TEAMS + HOPELESS);
  await createSource(server, "gp_src_analytics", ANALYTICS);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await server.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const whale: WorldRequest = { source: "gp_src_teams", world: "whale", size: 1, special: null, seed: 41, maxLimit: 100 };

async function rowsOf<T extends object>(database: string, sql: string): Promise<T[]> {
  return withClient(server, database, async (client) => (await client.query<T>(sql)).rows);
}

async function builds(): Promise<string[]> {
  return (await server.databases()).map((database) => database.name).filter((name) => name.startsWith("gp_build_"));
}

describe("a schema with every kind of rule", () => {
  test.each([
    ["whale", null], ["popular_few", null], ["wide", null], ["even", null], ["awkward", null], ["awkward", "ties"],
    ["awkward", "blanks"], ["awkward", "empty"], ["awkward", "duplicates"], ["awkward", "long_text"],
  ] as const)("grows every table in %s with %s, and every rule holds", async (world, special) => {
    const built = await buildWorld(server, { ...whale, world, special });
    expect(built.info.notGrown).toEqual([]);
    expect(built.info.shapeMatch).toEqual({ status: "pass", worstGap: 0 });
    expect(built.rows).toMatchObject({
      Team: world === "wide" ? 1000 : 100, User: 5000, tags: 5000, docs: 5000, "billing.invoices": 5000, prices: 5000,
      currencies: 10, // Nothing was in it, but prices need it.
      settings: 5000, // One for each user.
    });
    expect(await withClient(server, built.info.template, recheckRules)).toBeGreaterThan(10);
  });

  test("keeps links inside one customer, and closes circles", async () => {
    const { info } = await buildWorld(server, whale);
    const [found] = await rowsOf<Record<string, number>>(info.template, `SELECT
      (SELECT count(*) FROM "Team" t JOIN "User" u ON u.id = t."ownerId" WHERE u."teamId" <> t.id AND t.slug NOT IN ('team-2'))::int AS "foreignOwners",
      (SELECT count(*) FROM "Team" WHERE "ownerId" IS NOT NULL)::int AS owners,
      (SELECT count(*) FROM "User" u JOIN "User" m ON m.id = u."managerId" WHERE m."teamId" <> u."teamId" AND u.id > 6)::int AS "foreignManagers",
      (SELECT count(*) FROM "User" WHERE "managerId" >= id)::int AS "youngerManagers",
      (SELECT count(*) FROM "User" WHERE "managerId" IS NOT NULL)::int AS managed,
      (SELECT count(*) FROM versions v JOIN "User" u ON u.id = v.author WHERE u."teamId" <> v.team_id AND v.version > 2)::int AS "foreignAuthors"`);
    expect(found).toMatchObject({ foreignOwners: 0, foreignManagers: 0, youngerManagers: 0, foreignAuthors: 0 });
    expect(found!["owners"]).toBeGreaterThan(90);
    expect(found!["managed"]).toBeGreaterThan(3000);
  });

  test("the app can go on adding rows", async () => {
    const { info } = await buildWorld(server, whale);
    await server.copyTemplate(info.template, "gp_run_next");
    const [row] = await rowsOf<{ id: number }>("gp_run_next", `
      INSERT INTO "User" ("teamId", email, "createdAt", "updatedAt") SELECT id, 'new@example.com', now(), now() FROM "Team" LIMIT 1 RETURNING id`);
    expect(row!.id).toBe(5001);
    await rowsOf("gp_run_next", `INSERT INTO billing.invoices (team_id, kind) SELECT id, 'paid' FROM "Team" LIMIT 1`);
    await server.dropDatabase("gp_run_next");
  });

  test("never touches a row of the app's tests", async () => {
    const read = (database: string, table: string) =>
      rowsOf<{ line: string }>(database, `SELECT t::text AS line FROM ${table} t`).then((rows) => rows.map((row) => row.line));
    const { info } = await buildWorld(server, { ...whale, world: "popular_few" });
    for (const table of ['"Team"', '"User"', "settings", "tags", "user_tags", "docs", "versions", "billing.invoices"]) {
      const after = new Set(await read(info.template, table));
      const before = await read("gp_src_teams", table);
      expect(before.length, table).toBeGreaterThan(0);
      expect(before.filter((line) => !after.has(line)), table).toEqual([]);
    }
  });

  test("the same seed gives the same data twice, and another seed does not", async () => {
    const content = (database: string) =>
      withClient(server, database, async (client) => hashContent(client, await readSchema(client)));
    const first = await buildWorld(server, whale);
    const hash = await content(first.info.template);
    await server.dropDatabase(first.info.template);
    const second = await buildWorld(server, whale);
    expect(second).toEqual(first);
    expect(await content(second.info.template)).toBe(hash);
    const other = await buildWorld(server, { ...whale, seed: 42 });
    expect(await content(other.info.template)).not.toBe(hash);
  });

  test("a finished world is reused", async () => {
    const first = await buildWorld(server, whale);
    const log = vi.fn();
    expect(await buildWorld(server, whale, { log })).toEqual(first);
    expect(log).not.toHaveBeenCalled();
  });

  test("another customer can be the test customer", async () => {
    const [team] = await rowsOf<{ id: string }>("gp_src_teams", `SELECT id FROM "Team" WHERE slug = 'team-3'`);
    const built = await buildWorld(server, { ...whale, testCustomer: team!.id });
    expect(built.testCustomer).toEqual([team!.id]);
    const [users] = await rowsOf<{ n: number }>(built.info.template, `SELECT count(*)::int AS n FROM "User" WHERE "teamId" = '${team!.id}'`);
    expect(users!.n).toBe(1000);
    await expect(buildWorld(server, { ...whale, testCustomer: "nobody" })).rejects.toThrow("Team has no row nobody");
    expect(await builds()).toEqual([]);
  });

  test("follows a shape profile, and says what it does not cover", async () => {
    const profile = {
      version: 1 as const, blankRates: [], rowsPerMonth: [], namesHidden: false, largestRounded: false,
      foreignKeys: [{
        table: "User", columns: ["teamId"], parentTable: "Team",
        parentsWithChildren: 90, p50: 30, p90: 90, p99: 300, largest: 700, topShare: 0.14,
      }],
    };
    const built = await buildWorld(server, { ...whale, world: "profile", profile });
    const users = built.links.find((link) => link.table === "User")!;
    expect(users.measured).toMatchObject({ largest: 700, testShare: 0.14 });
    expect(users.measured.parentsWithChildren).toBeLessThanOrEqual(100);
    expect(built.info.assumptions.join()).toContain("does not cover docs.team_id");
    expect(built.info.checkSql).toMatch(/^SELECT .* GROUP BY .*;$/);
    await rowsOf(built.info.template, built.info.checkSql!);
  });
});

describe("what cannot grow", () => {
  test("is listed with its reason, and the rest grows", async () => {
    const { info, rows } = await buildWorld(server, { ...whale, source: "gp_src_hopeless" });
    const why = Object.fromEntries(info.notGrown.map((line) => [line.slice(0, line.indexOf(":")), line]));
    expect(Object.keys(why).sort()).toEqual(["below_impossible", "egg", "guarded", "hen", "impossible", "levels", "shapes"]);
    expect(why["impossible"]).toMatch(/violates check constraint "impossible_only_one_check"/);
    expect(why["below_impossible"]).toContain("its parent impossible was not grown");
    expect(why["guarded"]).toContain("only the app may add rows");
    expect(why["hen"]).toContain("in a circle of required links");
    expect(why["shapes"]).toContain("no example value is known for outline (polygon)");
    expect(why["levels"]).toContain("its unique key levels_pkey");
    expect(rows).toMatchObject({ User: 5000, impossible: 0, guarded: 0 });
    expect(info.assumptions.join()).not.toMatch(/impossible|guarded|levels/);
  });

  test("gets one more chance with other generators", async () => {
    const source = "gp_src_codes";
    await createSource(server, source, `${TEAMS}
      CREATE TABLE codes (team_id uuid NOT NULL REFERENCES "Team", code text UNIQUE NOT NULL CHECK (code ~ '^C/[0-9]+$'), level int CHECK (level < 4));`);
    const repair = vi.fn(() => Promise.resolve({
      code: { type: "pattern" as const, pattern: "C/{n}" }, level: { type: "range" as const, min: 1, max: 3 },
    }));
    const built = await buildWorld(server, { ...whale, source }, { repair });
    expect(repair).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "codes" }), expect.stringMatching(/violates check constraint/));
    expect(built.info.notGrown).toEqual([]);
    const levels = await rowsOf<{ level: number }>(built.info.template, "SELECT DISTINCT level FROM codes ORDER BY 1");
    expect(levels.map((row) => row.level)).toEqual([1, 2, 3]);

    await server.dropDatabase(built.info.template);
    const failed = await buildWorld(server, { ...whale, source }, { repair: () => Promise.reject(new Error("no model")) });
    expect(failed.info.notGrown).toEqual([expect.stringMatching(/^codes: .*violates check constraint/)]);
    await server.dropDatabase(failed.info.template);
    // A generator may not fill a link.
    const wrong = () => Promise.resolve({ team_id: { type: "pattern" as const, pattern: "x" } });
    expect((await buildWorld(server, { ...whale, source }, { repair: wrong })).info.notGrown).toHaveLength(1);
  });
});

test("grows an app without foreign keys or rows", async () => {
  const { info, rows } = await buildWorld(server, { ...whale, source: "gp_src_analytics", world: "wide", size: 2 });
  expect(info.notGrown).toEqual([]);
  expect(rows).toEqual({ user: 10, website: 2000, session: 10_000, website_event: 10_000, event_data: 10_000 });
  expect(info.assumptions.join("\n")).toMatch(/taken as links because of their names: .*website_event\.session_id/);
  expect(info.assumptions.join("\n")).toContain("made up by type");
  const [mixed] = await rowsOf<{ n: number }>(info.template, `
    SELECT count(*)::int AS n FROM website_event e LEFT JOIN session s USING (session_id) WHERE s.website_id IS DISTINCT FROM e.website_id`);
  expect(mixed!.n).toBe(0);
});

describe("worlds that must not be used", () => {
  const later = (statement: string) => `
    CREATE FUNCTION meddle() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${statement}; RETURN NEW; END $$;
    CREATE TRIGGER meddle BEFORE INSERT ON docs FOR EACH ROW EXECUTE FUNCTION meddle();`;

  test.each([
    // Every row is valid, but one team gets them all.
    ["gp_src_wrong", `NEW.team_id := md5('t1')::uuid`, /docs\.team_id misses the shape of even by 0\.9\d/],
    ["gp_src_changed", `UPDATE settings SET theme = 'light'`, /1 rows that the app's tests created in settings have changed/],
  ])("%s is refused and leaves nothing behind", async (source, statement, reason) => {
    await createSource(server, source, TEAMS + later(statement));
    const before = (await server.databases()).map((database) => database.name);
    await expect(buildWorld(server, { ...whale, source, world: "even" })).rejects.toThrow(reason);
    expect((await server.databases()).map((database) => database.name)).toEqual(before);
  });

  test("a wrong shape has its own error", async () => {
    const error = await buildWorld(server, { ...whale, source: "gp_src_wrong", world: "even" }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(WorldRejected);
    expect((error as WorldRejected).worstGap).toBeGreaterThan(0.9);
  });

  test.each([
    ["gp_src_loose", "CREATE TABLE notes (id int PRIMARY KEY, at date)", "No table links to another one"],
    ["gp_src_stuck", `CREATE TABLE shops (id int PRIMARY KEY CHECK (id < 5), created_at date);
      CREATE TABLE sales (id int PRIMARY KEY, shop int NOT NULL REFERENCES shops, at date)`, /shops: .*violates check constraint .*; sales: /],
  ])("%s, where nothing grows, does not pass as a world", async (source, sql, reason) => {
    await createSource(server, source, sql);
    await expect(buildWorld(server, { ...whale, source })).rejects.toThrow(reason);
    expect(await builds()).toEqual([]);
  });

  test("a full disk stops the build before it starts", () => {
    const gib = 2 ** 30;
    expect(() => assertRoom(8 * gib, 12 * gib)).not.toThrow();
    expect(() => assertRoom(7.9 * gib, 0)).toThrow("Only 7.9 GB of disk are free");
    expect(() => assertRoom(100 * gib, 12.1 * gib)).toThrow("already take 12.1 GB");
  });
});

test("a build that was killed halfway starts again and leaves nothing behind", async () => {
  const folder = path.join(root, "killed");
  const first = await startServer({ folder });
  await createSource(first, "gp_src_teams", TEAMS);
  await first.stop();

  const child = spawn(process.execPath, [path.join(import.meta.dirname, "build-world.ts"), folder, "gp_src_teams"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  await once(child.stdout, "data");
  child.kill("SIGKILL");
  await once(child, "exit");

  const again = await startServer({ folder });
  try {
    expect((await again.databases()).map((database) => database.name)).toEqual(["gp_src_teams"]);
    const built = await buildWorld(again, { ...whale, size: 10 });
    expect(built.info).toMatchObject({ notGrown: [], shapeMatch: { status: "pass" } });
    expect(await withClient(again, built.info.template, recheckRules)).toBeGreaterThan(10);
    expect((await again.databases()).map((database) => database.name)).toEqual(["gp_src_teams", built.info.template]);
  } finally {
    await again.stop();
  }
});

test("the rules see growth, dates and lookups", async () => {
  const plan = await withClient(server, "gp_src_hopeless", async (client) => rulesPlan(await readSchema(client)));
  expect(plan.root).toBe("Team");
  const tables = Object.fromEntries(plan.tables.map((table) => [table.table, table]));
  expect(tables["User"]).toMatchObject({ growth: "customers_and_time", createdColumn: "createdAt" });
  expect(tables["tags"]).toMatchObject({ growth: "customers", createdColumn: null });
  expect(tables["currencies"]).toMatchObject({ growth: "fixed" });
});
