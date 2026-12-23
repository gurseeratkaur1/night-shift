import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { startServer, type Server } from "../../packages/pglab/src/index.ts";
import { BENCH, Checkout, readExpected } from "./orders-app.ts";

const TIMEOUT = 120_000;
vi.setConfig({ testTimeout: TIMEOUT, hookTimeout: TIMEOUT });

const expected = await readExpected();

/**
 * Customer 1 has more orders than the export returns, in groups that share one time, and one such group crosses the
 * cut-off. Customer 2 is ordinary. Customer 3 has nothing. Several customers paid the same.
 */
const DATA = `
  INSERT INTO customers (name, email, country_code)
  SELECT 'c' || g, g || '@c.example', CASE WHEN g % 3 > 0 THEN 'IN' END FROM generate_series(1, 30) g;
  INSERT INTO users (customer_id, name, email)
  SELECT 1 + g % 2, 'u' || g % 7, g || '@u.example' FROM generate_series(1, 20) g;
  INSERT INTO products (sku, name, price_cents) SELECT 's' || g, 'p' || g % 4, g * 100 FROM generate_series(1, 14) g;
  INSERT INTO orders (customer_id, placed_by, status, total_cents, shipping_address, note, created_at)
  SELECT CASE WHEN g <= 2100 THEN 1 WHEN g <= 2150 THEN 2 ELSE 4 + g % 20 END,
         CASE WHEN g % 5 > 0 THEN 1 + g % 20 END,
         (enum_range(NULL::order_status))[1 + g % 4],
         100 * (g % 3), 'a', CASE WHEN g % 4 = 0 THEN 'n' END,
         timestamptz '2026-01-01Z' + g / 30 * interval '7 hours'
  FROM generate_series(1, 2400) g;
  INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
  SELECT 1 + g * 7 % 2390, 1 + g % 13, 1 + g % 2, 100 FROM generate_series(1, 4000) g;
  INSERT INTO sessions (user_id, device, created_at, revoked_at)
  SELECT 1 + g % 20, 'd' || g % 3, timestamptz '2026-01-01Z' + g / 4 * interval '1 hour',
         CASE WHEN g % 3 = 0 THEN timestamptz '2027-01-01Z' END
  FROM generate_series(1, 300) g;
  ANALYZE`;

/** Every read endpoint, and more than one way to call those that take a customer. */
const READS: Record<string, string[]> = {
  "GET /countries": ["/countries"],
  "GET /customers/:id/orders": [1, 2, 3, 4].map((id) => `/customers/${id}/orders`),
  "GET /customers/:id/related": [1, 2, 3, 4].map((id) => `/customers/${id}/related`),
  "GET /customers/:id/summary": [1, 2, 3, 4].map((id) => `/customers/${id}/summary`),
  "GET /products/busiest": ["/products/busiest"],
  "GET /orders/recent": ["/orders/recent"],
  "GET /orders/:id": ["/orders/1", "/orders/2400"],
  "GET /reports/top-customers": ["/reports/top-customers"],
  "GET /export": [1, 2, 3, 4].map((id) => `/export?customerId=${id}`),
  "GET /sessions": ["/sessions"],
  "GET /sessions/all": ["/sessions/all"],
};

let root: string;
let server: Server;
let original: Checkout;
let answers: Record<string, unknown>;
beforeAll(async () => {
  vi.stubEnv("GP_DATABASE_URL", undefined);
  root = await mkdtemp(path.join(os.tmpdir(), "gp-bench-"));
  server = await startServer({ folder: path.join(root, "pg") });
  original = await Checkout.create(path.join(root, "original"));
  await server.createDatabase("gp_tpl_filled");
  await original.migrate(server.url("gp_tpl_filled"));
  const client = await server.connect("gp_tpl_filled");
  await client.query(DATA);
  await client.end();
  answers = await readAll(original);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await server.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

/** What the app answers on its own copy of the filled database. */
async function readAll(checkout: Checkout): Promise<Record<string, unknown>> {
  await server.copyTemplate("gp_tpl_filled", "gp_run_read");
  const url = server.url("gp_run_read");
  await checkout.migrate(url);
  const bodies = await checkout.serve(url, async (baseUrl) => {
    const found: Record<string, unknown> = {};
    for (const target of Object.values(READS).flat()) {
      const response = await fetch(baseUrl + target);
      expect(response.status, target).toBe(200);
      found[target] = await response.json();
    }
    return found;
  });
  await server.dropDatabase("gp_run_read");
  return bodies;
}

async function runOwnTests(checkout: Checkout): Promise<string> {
  await server.createDatabase("gp_run_suite");
  const url = server.url("gp_run_suite");
  await checkout.migrate(url);
  const output = await checkout.serve(url, (baseUrl) => checkout.test(baseUrl));
  await server.dropDatabase("gp_run_suite");
  return output;
}

test("expected.json lists every endpoint of the app once", async () => {
  const module = await import(pathToFileURL(path.join(original.folder, "src/routes.js")).href) as {
    routes: { method: string; path: string }[];
  };
  const served = module.routes.map((route) => `${route.method} ${route.path}`);
  expect(expected.endpoints.map((endpoint) => endpoint.request).sort()).toEqual(served.sort());
  const reads = expected.endpoints.filter((endpoint) => endpoint.kind === "read");
  expect(reads.map((endpoint) => endpoint.request).sort()).toEqual(Object.keys(READS).sort());
});

test("every planted problem has a repair, except the one for a person", async () => {
  const problems = expected.endpoints.filter((endpoint) => endpoint.label === "climbs");
  const repaired = new Set(expected.repairs.map((repair) => repair.request));
  expect(problems.filter((endpoint) => !repaired.has(endpoint.request)).map((endpoint) => endpoint.request))
    .toEqual(problems.filter((endpoint) => endpoint.needsPerson).map((endpoint) => endpoint.request));
  expect(expected.repairs.map((repair) => repair.patch).sort())
    .toEqual((await readdir(path.join(BENCH, "repairs"))).sort());
});

describe("the original app", () => {
  test("passes its own tests", async () => {
    expect(await runOwnTests(original)).toMatch(/fail 0/);
  });

  test("the filled database reaches the cut-offs", () => {
    const exported = answers["/export?customerId=1"] as { createdAt: string }[];
    expect(exported).toHaveLength(2000);
    // The oldest exported time is shared by orders on both sides of the cut-off.
    const last = exported.at(-1)!.createdAt;
    expect(exported.filter((order) => order.createdAt === last).length % 30).not.toBe(0);
    expect(answers["/customers/1/related"]).toHaveLength(10);
    expect(answers["/customers/3/related"]).toEqual([]);
    const top = answers["/reports/top-customers"] as { totalCents: number }[];
    expect(new Set(top.map((row) => row.totalCents)).size).toBeLessThan(top.length);
  });
});

describe.each(expected.repairs)("the repair $patch", ({ patch }) => {
  let repaired: Checkout;
  beforeAll(async () => {
    repaired = await Checkout.create(path.join(root, patch), patch);
  });

  test("changes every file that it names", async () => {
    const text = await readFile(path.join(BENCH, "repairs", patch), "utf8");
    const files = [...text.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((match) => match[1]!);
    expect(files).not.toEqual([]);
    for (const file of files) {
      const before = await readFile(path.join(original.folder, file), "utf8").catch(() => undefined);
      expect(await readFile(path.join(repaired.folder, file), "utf8"), file).not.toBe(before);
    }
  });

  test("passes the app's own tests", async () => {
    expect(await runOwnTests(repaired)).toMatch(/fail 0/);
  });

  test("gives the same answers as the original", async () => {
    expect(await readAll(repaired)).toEqual(answers);
  });
});
