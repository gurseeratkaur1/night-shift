import { describe, expect, test } from "vitest";
import { RequestPack, TargetConfig } from "../src/index.ts";

describe("TargetConfig", () => {
  const config = {
    install: ["npm", "ci"], migrate: ["npm", "run", "migrate"], start: ["npm", "start"],
    test: ["npm", "test"], env: { databaseUrl: "DATABASE_URL", port: "PORT", baseUrl: "BASE_URL" },
    healthPath: "/health",
  };

  test("reads the example from the plan", () => {
    expect(TargetConfig.parse(config)).toEqual(config);
  });

  test.each([
    ["an empty command", { start: [] }],
    ["a shell line", { start: "npm start" }],
    ["a value in place of a variable name", { env: { ...config.env, port: "PORT=3000" } }],
    ["an unknown key", { build: ["npm", "run", "build"] }],
  ])("refuses %s", (_name, change) => {
    expect(TargetConfig.safeParse({ ...config, ...change }).success).toBe(false);
  });
});

describe("RequestPack", () => {
  const pack = {
    version: 1,
    source: "hand_written",
    logins: [{
      name: "alice",
      call: { method: "POST", path: "/login", headers: {}, body: { email: "alice@example.com" } },
      credential: { from: "body", path: ["token"], header: "Authorization", prefix: "Bearer " },
    }],
    requests: [{
      request: "GET /orders/:id", kind: "read", ordered: false,
      call: { method: "GET", path: "/orders/7", headers: {}, body: null },
      login: "alice", status: 200, response: { id: 7 }, sql: ["SELECT * FROM orders WHERE id = $1"],
    }],
    normalise: [{
      request: "GET /orders/:id", path: ["servedAt"], kind: "timestamp", why: "Differs between two replays",
    }],
    skipped: [{ request: "GET /health", why: "Causes no SQL" }],
  };

  test("reads a pack", () => {
    expect(RequestPack.parse(pack)).toEqual(pack);
  });

  test("refuses a request whose login is missing", () => {
    expect(() => RequestPack.parse({ ...pack, logins: [] })).toThrow("no login is named alice");
  });
});
