import assert from "node:assert/strict";
import { test } from "node:test";
import { call, create, createShop, get } from "./api.js";

test("lists open sessions, newest first, until they are revoked", async () => {
  const { users: [asha, ben] } = await createShop("elm");
  const before = (await get("/sessions")).body.open;
  const phone = await create("/sessions", { userId: asha.id, device: "phone" });
  const laptop = await create("/sessions", { userId: ben.id, device: "laptop" });
  const tablet = await create("/sessions", { userId: ben.id, device: "tablet" });
  assert.equal(phone.revokedAt, null);

  const revoked = await call("DELETE", `/sessions/${laptop.id}`);
  assert.equal(revoked.status, 200);
  assert.notEqual(revoked.body.revokedAt, null);
  assert.deepEqual((await call("DELETE", `/sessions/${laptop.id}`)).body, revoked.body);

  const { status, body } = await get("/sessions");
  assert.equal(status, 200);
  assert.equal(body.open, before + 2);
  assert.deepEqual(body.latest.slice(0, 2), [tablet, phone]);

  const all = await get("/sessions/all");
  assert.equal(all.status, 200);
  assert.deepEqual(all.body.slice(-3), [phone, revoked.body, tablet]);
});

test("refuses a session for nobody", async () => {
  assert.equal((await call("POST", "/sessions", { userId: 999999999, device: "phone" })).status, 400);
  assert.equal((await call("DELETE", "/sessions/999999999")).status, 404);
});
