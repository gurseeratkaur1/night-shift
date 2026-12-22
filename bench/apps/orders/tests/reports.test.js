import assert from "node:assert/strict";
import { before, test } from "node:test";
import { createShop, get, placeOrder } from "./api.js";

let first;
let second;
before(async () => {
  first = await createShop("cedar");
  second = await createShop("dahlia");
  // Both pay the same amount, more than any other test does.
  for (const { customer, users: [asha], products: [desk] } of [first, second]) {
    await placeOrder(customer, [[desk, 40]], { placedBy: asha.id, status: "paid", createdAt: "2026-06-01T10:00:00Z" });
  }
});

test("ranks customers by what they paid, then by age", async () => {
  const { status, body } = await get("/reports/top-customers");
  assert.equal(status, 200);
  assert.ok(body.length <= 10);
  assert.deepEqual(body.slice(0, 2), [
    { id: first.customer.id, name: "cedar", country: "India", totalCents: 1000000 },
    { id: second.customer.id, name: "dahlia", country: "India", totalCents: 1000000 },
  ]);
});

test("ranks products by units sold, then by age", async () => {
  const { status, body } = await get("/products/busiest");
  assert.equal(status, 200);
  assert.ok(body.length <= 10);
  const [desk] = first.products;
  const [otherDesk] = second.products;
  assert.deepEqual(body.slice(0, 2), [
    { id: desk.id, sku: "cedar-desk", name: "desk by cedar", units: 40 },
    { id: otherDesk.id, sku: "dahlia-desk", name: "desk by dahlia", units: 40 },
  ]);
});

test("exports the orders of one customer, newest first", async () => {
  const { customer, users: [, ben], products: [desk, lamp] } = first;
  const sameTime = { createdAt: "2026-06-02T10:00:00Z" };
  const a = await placeOrder(customer, [[lamp, 1], [desk, 1]], { ...sameTime, placedBy: ben.id });
  const b = await placeOrder(customer, [[lamp, 2]], sameTime);
  const { status, body } = await get(`/export?customerId=${customer.id}`);
  assert.equal(status, 200);
  assert.equal(body.length, 3);
  assert.deepEqual(body.slice(0, 2), [
    {
      id: b.id, status: "placed", totalCents: 8000, createdAt: "2026-06-02T10:00:00.000Z", placedBy: null,
      items: [{ sku: "cedar-lamp", quantity: 2, lineTotalCents: 8000 }],
    },
    {
      id: a.id, status: "placed", totalCents: 29000, createdAt: "2026-06-02T10:00:00.000Z", placedBy: "Ben of cedar",
      items: [
        { sku: "cedar-lamp", quantity: 1, lineTotalCents: 4000 },
        { sku: "cedar-desk", quantity: 1, lineTotalCents: 25000 },
      ],
    },
  ]);
  assert.equal((await get("/export")).status, 400);
});
