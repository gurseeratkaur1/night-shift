import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { buildWorld, VARIANTS, type BuiltWorld, type WorldRequest } from "../../packages/grower/src/index.ts";
import { startServer, type Server } from "../../packages/pglab/src/index.ts";
import { Checkout } from "./orders-app.ts";

const TIMEOUT = 180_000;
vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

/** The largest LIMIT of the bench app, in GET /export. */
const EXPORT_LIMIT = 2000;
const SOURCE = "gp_src_orders";

let root: string;
let server: Server;
let app: Checkout;
beforeAll(async () => {
  vi.stubEnv("GP_DATABASE_URL", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-worlds-"));
  server = await startServer({ folder: path.join(root, "pg") });
  app = await Checkout.create(path.join(root, "app"));
  await server.createDatabase(SOURCE);
  await app.migrate(server.url(SOURCE));
  await app.serve(server.url(SOURCE), (baseUrl) => app.test(baseUrl));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await server.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

const build = (request: Partial<WorldRequest>): Promise<BuiltWorld> =>
  buildWorld(server, { source: SOURCE, world: "awkward", size: 1, special: null, seed: 41, maxLimit: EXPORT_LIMIT, ...request });

/** The numbers in the first row that a query gives in this world. */
async function measure(world: BuiltWorld, sql: string): Promise<Record<string, number>> {
  const client = await server.connect(world.info.template);
  try {
    return (await client.query<Record<string, number>>(sql)).rows[0]!;
  } finally {
    await client.end();
  }
}

/** One column for each thing that a special case is about. */
const SPECIAL_CASES = `SELECT
  (SELECT count(*) - count(DISTINCT created_at) FROM orders WHERE customer_id = 1)::int AS ties,
  (SELECT count(*) FROM orders WHERE placed_by IS NULL AND id > (SELECT max(id) - 4000 FROM orders))::int AS blanks,
  (SELECT count(*) FROM customers c WHERE NOT EXISTS (SELECT FROM orders o WHERE o.customer_id = c.id))::int AS empty,
  (SELECT count(*) - count(DISTINCT name) FROM customers)::int AS duplicates,
  (SELECT max(length(name)) FROM customers)::int AS long_text`;

describe("the bench app's worlds", () => {
  test.each(["popular_few", "whale", "wide", "even"] as const)("%s has the same totals at size 1 and 10", async (world) => {
    for (const size of [1, 10]) {
      const built = await build({ world, size });
      expect(built.info.notGrown).toEqual([]);
      expect(built.info.shapeMatch).toEqual({ status: "pass", worstGap: 0 });
      expect(built.rows).toEqual({
        customers: (world === "wide" ? 1000 : 100) * size,
        users: 5000 * size, orders: 5000 * size, order_items: 5000 * size, sessions: 5000 * size,
        products: 10, countries: 12, schema_migrations: 2,
      });
    }
  });

  test("the awkward base has none of the special cases", async () => {
    const found = await measure(await build({}), SPECIAL_CASES);
    // Customer 1 has no two orders at one time, and one customer of the app's tests has no orders.
    expect(found).toMatchObject({ ties: 0, blanks: 0, empty: 0, duplicates: 0 });
    expect(found["long_text"]).toBeLessThan(40);
  });

  test.each(VARIANTS)("%s has its special case, and not the others", async (special) => {
    const found = await measure(await build({ special }), SPECIAL_CASES);
    const least = { ties: 1000, blanks: 1500, empty: 90, duplicates: 80, long_text: 7000 };
    for (const name of VARIANTS) {
      if (name === special) expect(found[name], name).toBeGreaterThan(least[name]);
      else expect(found[name], name).toBeLessThan(name === "long_text" ? 40 : 1);
    }
  });

  test("a tie crosses every cut-off of the app", async () => {
    const world = await build({ special: "ties" });
    for (const limit of [20, EXPORT_LIMIT]) {
      expect(await measure(world, `
        SELECT count(DISTINCT created_at)::int AS times, count(*)::int AS rows FROM (
          SELECT created_at FROM orders WHERE customer_id = 1 ORDER BY created_at DESC, id DESC OFFSET ${limit - 1} LIMIT 2) x`),
      `limit ${limit}`).toEqual({ times: 1, rows: 2 });
    }
    // The tenth and eleventh customer paid the same.
    expect(await measure(world, `
      SELECT count(DISTINCT total)::int AS totals FROM (
        SELECT sum(total_cents) AS total FROM orders WHERE status = 'paid' GROUP BY customer_id ORDER BY 1 DESC OFFSET 9 LIMIT 2) x`))
      .toEqual({ totals: 1 });
    expect(await measure(world, `
      SELECT count(DISTINCT created_at)::int AS times FROM (
        SELECT created_at FROM sessions WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC OFFSET 49 LIMIT 2) x`))
      .toEqual({ times: 1 });
  });

  test("the app works on a world", async () => {
    const world = await build({ world: "whale" });
    await server.copyTemplate(world.info.template, "gp_run_app");
    await app.serve(server.url("gp_run_app"), async (baseUrl) => {
      const exported = await (await fetch(`${baseUrl}/export?customerId=${world.testCustomer![0]}`)).json() as { items: unknown[] }[];
      expect(exported).toHaveLength(1000);
      expect(exported.some((order) => order.items.length > 1)).toBe(true);
      const created = await fetch(`${baseUrl}/customers`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "New", email: "new@example.com", countryCode: "IN" }),
      });
      expect(created.status).toBe(201);
    });
    await server.dropDatabase("gp_run_app");
  });
});
