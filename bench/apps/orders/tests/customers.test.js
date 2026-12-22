import assert from "node:assert/strict";
import { before, test } from "node:test";
import { call, create, createShop, get, placeOrder } from "./api.js";

let shop;
let orders;
before(async () => {
  shop = await createShop("acme");
  const { customer, users: [asha, ben], products: [desk, lamp] } = shop;
  orders = [
    await placeOrder(customer, [[desk, 1]], { placedBy: asha.id, status: "paid", createdAt: "2026-03-02T09:00:00Z" }),
    await placeOrder(customer, [[lamp, 2]], { placedBy: ben.id, status: "paid", createdAt: "2026-03-02T15:00:00Z" }),
    await placeOrder(customer, [[lamp, 1]], { status: "cancelled", createdAt: "2026-03-02T16:00:00Z" }),
    await placeOrder(customer, [[desk, 2], [lamp, 1]], { placedBy: asha.id, createdAt: "2026-04-11T08:30:00Z" }),
  ];
});

test("lists the countries by name", async () => {
  const { status, body } = await get("/countries");
  assert.equal(status, 200);
  assert.equal(body.length, 12);
  assert.deepEqual(body[0], { code: "AU", name: "Australia" });
});

test("refuses a second customer with the same email", async () => {
  const response = await call("POST", "/customers", { name: "Copy", email: "acme@example.com" });
  assert.equal(response.status, 409);
});

test("refuses a customer in an unknown country", async () => {
  const response = await call("POST", "/customers", { name: "Far", email: "far@example.com", countryCode: "ZZ" });
  assert.equal(response.status, 400);
});

test("shows the latest orders and the count per status", async () => {
  const { status, body } = await get(`/customers/${shop.customer.id}/orders`);
  assert.equal(status, 200);
  assert.deepEqual(body.customer, { id: shop.customer.id, name: "acme" });
  assert.deepEqual(body.statuses, [
    { status: "draft", orders: 0, lastAt: null },
    { status: "placed", orders: 1, lastAt: "2026-04-11T08:30:00.000Z" },
    { status: "paid", orders: 2, lastAt: "2026-03-02T15:00:00.000Z" },
    { status: "shipped", orders: 0, lastAt: null },
    { status: "cancelled", orders: 1, lastAt: "2026-03-02T16:00:00.000Z" },
  ]);
  assert.deepEqual(body.latest.map((order) => order.id), orders.map((order) => order.id).reverse());
  assert.deepEqual(body.latest.map((order) => order.placedBy), [
    "Asha of acme", null, "Ben of acme", "Asha of acme",
  ]);
});

test("ranks the people who order on the same days", async () => {
  const { status, body } = await get(`/customers/${shop.customer.id}/related`);
  assert.equal(status, 200);
  // Three orders on 2 March: one each from Asha and Ben, and one from nobody.
  const [asha, ben] = shop.users;
  assert.deepEqual(body, [
    { id: asha.id, name: asha.name, sharedOrders: 2 },
    { id: ben.id, name: ben.name, sharedOrders: 2 },
  ]);
});

test("summarises a customer", async () => {
  const { status, body } = await get(`/customers/${shop.customer.id}/summary`);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    id: shop.customer.id, name: "acme", email: "acme@example.com", country: "India",
    users: 2, paidOrders: 2, paidCents: 33000, lastPaidAt: "2026-03-02T15:00:00.000Z",
  });
});

test("answers for a customer without country, people or orders", async () => {
  const empty = await create("/customers", { name: "empty", email: "empty@example.com" });
  assert.equal(empty.countryCode, null);
  const summary = await get(`/customers/${empty.id}/summary`);
  assert.equal(summary.body.country, null);
  assert.equal(summary.body.paidCents, 0);
  const list = await get(`/customers/${empty.id}/orders`);
  assert.deepEqual(list.body.latest, []);
  assert.deepEqual(list.body.statuses.map((row) => row.orders), [0, 0, 0, 0, 0]);
  assert.deepEqual((await get(`/customers/${empty.id}/related`)).body, []);
});

test("says when a customer does not exist", async () => {
  assert.equal((await get("/customers/999999999/summary")).status, 404);
  assert.equal((await get("/customers/999999999/orders")).status, 404);
  assert.equal((await get("/customers/abc/summary")).status, 400);
});
