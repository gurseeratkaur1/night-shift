import { expect, test } from "vitest";
import { ShapeProfile } from "../src/index.ts";

const key = {
  table: "orders", columns: ["customer_id"], parentTable: "customers",
  parentsWithChildren: 200, p50: 3, p90: 12.5, p99: 80, largest: 4000, topShare: 0.2,
};
const profile = {
  version: 1,
  foreignKeys: [key],
  blankRates: [{ table: "orders", column: "coupon", rate: 0.4 }],
  rowsPerMonth: [{ table: "orders", column: "created_at", months: [{ month: "2026-11", rows: 900 }] }],
  namesHidden: false,
  largestRounded: false,
};

test("reads a shape profile", () => {
  expect(ShapeProfile.parse(profile)).toEqual(profile);
});

test.each([
  ["a group of fewer than 20 parents", { parentsWithChildren: 19 }],
  ["percentiles that decrease", { p90: 2 }],
  ["a share above 1", { topShare: 1.2 }],
  ["a value from a row", { topParent: "alice@example.com" }],
])("refuses %s", (_name, change) => {
  const foreignKeys = [{ ...key, ...change }];
  expect(ShapeProfile.safeParse({ ...profile, foreignKeys }).success).toBe(false);
});
