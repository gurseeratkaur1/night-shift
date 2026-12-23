import { expect, test } from "vitest";
import { Generator, GrowthPlan } from "../src/index.ts";

const orders = {
  table: "orders", growth: "customers_and_time", createdColumn: "created_at",
  generators: { code: { type: "pattern", pattern: "ORD-{n}" } }, why: "Reaches customers",
};
const plan = { version: 1, source: "rules", root: "customers", tables: [orders] };

test("reads a growth plan", () => {
  expect(GrowthPlan.parse(plan)).toEqual(plan);
});

test("growth with time needs a creation date", () => {
  const tables = [{ ...orders, createdColumn: null }];
  expect(() => GrowthPlan.parse({ ...plan, tables })).toThrow("needs its creation date column");
});

test.each([
  { type: "sql", sql: "SELECT 1" },
  { type: "range", min: 2, max: 1 },
  { type: "choice", values: [] },
  { type: "copy", column: "a", sql: "SELECT 1" },
])("refuses generator %j", (generator) => {
  expect(Generator.safeParse(generator).success).toBe(false);
});
