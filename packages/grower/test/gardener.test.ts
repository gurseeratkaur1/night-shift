import type { ModelProvider } from "@future-agi/omega-core";
import { describe, expect, test, vi } from "vitest";
import { completePlan, fillOrder, gardenerRepair, planGrowth, rulesPlan, type Schema, type Table } from "../src/index.ts";

function table(name: string, columns: string[], links: Record<string, string> = {}): Table {
  return {
    name, sql: `"public"."${name}"`, rows: 1, primaryKey: ["id"], checks: [], triggers: [], indexed: ["id"], indexes: [],
    partitioned: false,
    columns: ["id", ...columns].map((column) => ({
      // A name with a question mark may be null.
      name: column.replace("?", ""), type: column.endsWith("_at") ? "date" : "integer",
      base: column.endsWith("_at") ? "date" : "int4", maxLength: null, notNull: !column.endsWith("?"),
      default: null, generated: column === "total", labels: null, restricted: false,
    })),
    uniques: [{ name: `${name}_pkey`, columns: ["id"], primary: true }],
    foreignKeys: Object.entries(links).map(([column, parent]) => ({
      name: `${name}_${column}`, columns: [column], parent, parentColumns: ["id"], inferred: false,
    })),
  };
}

const schemaOf = (...tables: Table[]): Schema => new Map(tables.map((each) => [each.name, each]));

const shop = schemaOf(
  table("countries", []),
  table("customers", ["country?", "created_at"], { country: "countries" }),
  table("orders", ["customer", "country?", "total", "note", "created_at"], { customer: "customers", country: "countries" }),
  table("items", ["order"], { order: "orders" }),
);

const answering = (content: string) => {
  const generate = vi.fn<ModelProvider["generate"]>(() => Promise.resolve({ content }));
  return { generate, gardener: { model: "fake", provider: { id: "fake", supports: ["text"], generate } satisfies ModelProvider } };
};

describe("the rules", () => {
  test("choose the customers, not a list that everything may point at", () => {
    const plan = rulesPlan(shop);
    expect(plan).toMatchObject({ source: "rules", root: "customers" });
    expect(plan.tables.map((each) => [each.table, each.growth])).toEqual([
      ["countries", "fixed"], ["customers", "customers_and_time"], ["orders", "customers_and_time"], ["items", "customers"],
    ]);
    expect(rulesPlan(shop, "orders").root).toBe("orders");
    expect(() => rulesPlan(shop, "nothing")).toThrow("There is no table nothing");
  });

  test("a large table with dates grows without customers", () => {
    const log = { ...table("log", ["created_at"]), rows: 5000 };
    expect(rulesPlan(schemaOf(log)).tables[0]).toMatchObject({ growth: "customers_and_time" });
    expect(rulesPlan(schemaOf(log)).root).toBeNull();
  });

  test("put parents first, open circles and name those that stay closed", () => {
    expect(fillOrder(shop).order).toEqual(["countries", "customers", "orders", "items"]);

    const open = fillOrder(schemaOf(table("a", ["b"], { b: "b" }), table("b", ["a?", "b?"], { a: "a", b: "b" })));
    expect(open.order).toEqual(["b", "a"]);
    expect([...open.deferred].map((key) => key.name)).toEqual(["b_a"]);

    const closed = fillOrder(schemaOf(
      table("child", ["a"], { a: "a" }), table("a", ["b"], { b: "b" }), table("b", ["a"], { a: "a" })));
    expect([...closed.blocked.keys()]).toEqual(["a", "b"]);
    expect(closed.order).toEqual(["a", "b", "child"]);
  });
});

describe("the Gardener", () => {
  const orders = {
    table: "orders", growth: "customers_and_time", createdColumn: "created_at", why: "Sales",
    generators: { note: { type: "range", min: 1, max: 5 } },
  };

  test("makes the plan, and the rules fill the gaps", async () => {
    const { gardener, generate } = answering(`Here it is:\n\`\`\`json\n${JSON.stringify({ root: "customers", tables: [orders] })}\n\`\`\``);
    const plan = await planGrowth(shop, { gardener, source: "SELECT 1 -- app code" });
    expect(plan).toMatchObject({ source: "model", root: "customers" });
    expect(plan.tables.find((each) => each.table === "orders")).toEqual(orders);
    expect(plan.tables).toHaveLength(4);
    const sent = JSON.stringify(generate.mock.calls[0]![0].messages);
    expect(sent).toContain("-- app code");
    expect(sent).toContain("created_at");
  });

  test("cannot overrule a root that a person chose", async () => {
    const { gardener } = answering(JSON.stringify({ root: "customers", tables: [] }));
    expect((await planGrowth(shop, { gardener, root: "orders" })).root).toBe("orders");
  });

  test.each([
    ["no JSON", "I cannot do that"],
    ["SQL", JSON.stringify({ root: "customers", tables: [{ ...orders, generators: { note: { type: "sql", sql: "SELECT 1" } } }] })],
    ["an unknown table", JSON.stringify({ root: "customers", tables: [{ ...orders, table: "ghosts" }] })],
    ["an unknown root", JSON.stringify({ root: "ghosts", tables: [] })],
    ["a table twice", JSON.stringify({ root: "customers", tables: [orders, orders] })],
    ["a wrong date column", JSON.stringify({ root: "customers", tables: [{ ...orders, createdColumn: "note" }] })],
    ["a value for a link", JSON.stringify({ root: "customers", tables: [{ ...orders, generators: { customer: orders.generators.note } }] })],
    ["a value for a computed column", JSON.stringify({ root: "customers", tables: [{ ...orders, generators: { total: orders.generators.note } }] })],
    ["a copy of an unknown column", JSON.stringify({ root: "customers", tables: [{ ...orders, generators: { note: { type: "copy", column: "x" } } }] })],
  ])("answers with %s, so the rules decide", async (_name, content) => {
    const log = vi.fn();
    expect(await planGrowth(shop, { gardener: answering(content).gardener, log })).toEqual(rulesPlan(shop));
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("so the rules decide"));
  });

  test("is not needed", async () => {
    expect(await planGrowth(shop)).toEqual(rulesPlan(shop));
  });

  test("repairs values from the fixed list of generators only", async () => {
    const target = shop.get("orders")!;
    const { gardener, generate } = answering('{"note": {"type": "choice", "values": [1, 2]}}');
    expect(await gardenerRepair(gardener)(target, "violates check")).toEqual({ note: { type: "choice", values: [1, 2] } });
    expect(JSON.stringify(generate.mock.calls[0]![0].messages)).toContain("violates check");
    await expect(gardenerRepair(answering('{"customer": {"type": "pattern", "pattern": "1"}}').gardener)(target, "x")).rejects.toThrow("cannot fill");
    await expect(gardenerRepair(answering('{"note": "now()"}').gardener)(target, "x")).rejects.toThrow();
  });
});

test("a plan from a file is checked too", () => {
  const plan = rulesPlan(shop);
  expect(completePlan({ ...plan, tables: [] }, shop)).toEqual(plan);
  expect(completePlan({ ...plan, root: null, tables: [] }, shop).root).toBe("customers");
});
