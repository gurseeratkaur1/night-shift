import assert from "node:assert/strict";
import { before, test } from "node:test";
import { call, createShop, get, placeOrder } from "./api.js";

let shop;
before(async () => {
  shop = await createShop("birch");
});

test("stores an order with its items and prices", async () => {
  const { customer, users: [asha], products: [desk, lamp] } = shop;
  const order = await placeOrder(customer, [[desk, 1], [lamp, 3]], {
    placedBy: asha.id, note: "Leave at the door", createdAt: "2026-05-04T10:00:00Z",
  });
  assert.equal(order.totalCents, 37000);
  assert.equal(order.status, "placed");

  const { status, body } = await get(`/orders/${order.id}`);
  assert.equal(status, 200);
  assert.deepEqual(body, {
    ...order,
    items: [
      { sku: "birch-desk", name: "desk by birch", quantity: 1, lineTotalCents: 25000 },
      { sku: "birch-lamp", name: "lamp by birch", quantity: 3, lineTotalCents: 12000 },
    ],
  });
});

test("changes the status of an order", async () => {
  const order = await placeOrder(shop.customer, [[shop.products[1], 1]], { createdAt: "2026-05-05T10:00:00Z" });
  const response = await call("PATCH", `/orders/${order.id}`, { status: "shipped" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ...order, status: "shipped" });
  assert.equal((await call("PATCH", `/orders/${order.id}`, { status: "lost" })).status, 400);
  assert.equal((await call("PATCH", "/orders/999999999", { status: "paid" })).status, 404);
});

test("refuses an order that makes no sense", async () => {
  const { customer, products: [desk] } = shop;
  const order = { customerId: customer.id, shippingAddress: "1 Park Lane" };
  assert.equal((await call("POST", "/orders", { ...order, items: [] })).status, 400);
  assert.equal((await call("POST", "/orders", { ...order, items: [{ productId: 999999999, quantity: 1 }] })).status, 400);
  assert.equal((await call("POST", "/orders", { ...order, items: [{ productId: desk.id, quantity: 0 }] })).status, 400);
});

test("shows the newest orders first", async () => {
  const older = await placeOrder(shop.customer, [[shop.products[1], 1]], { createdAt: "2026-05-06T10:00:00Z" });
  const newer = await placeOrder(shop.customer, [[shop.products[0], 1]], { createdAt: "2026-05-07T10:00:00Z" });
  const { status, body } = await get("/orders/recent");
  assert.equal(status, 200);
  assert.ok(body.length <= 50);
  assert.deepEqual(body.slice(0, 2), [
    { id: newer.id, status: "placed", totalCents: 25000, createdAt: "2026-05-07T10:00:00.000Z", customer: "birch" },
    { id: older.id, status: "placed", totalCents: 4000, createdAt: "2026-05-06T10:00:00.000Z", customer: "birch" },
  ]);
});

test("says when an order does not exist", async () => {
  assert.equal((await get("/orders/999999999")).status, 404);
  assert.equal((await get("/orders/abc")).status, 400);
  assert.equal((await get("/nothing")).status, 404);
});
