import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { normalise, ReplaySession, RequestPack, RequestTimeout, type RecordedRequest } from "../src/index.ts";

let server: Server;
let baseUrl: string;
let logins = 0;
beforeAll(async () => {
  // /login gives a token and two cookies. /echo answers with what it received. /slow never answers.
  server = createServer((request, response) => {
    void (async () => {
      if (request.url === "/slow") return;
      const body = request.method === "GET" ? null : await json(request);
      if (request.url === "/login") {
        logins += 1;
        response.writeHead(200, { "set-cookie": ["sid=1; Path=/; HttpOnly", "csrf=2"] });
        response.end(JSON.stringify({ auth: { token: `t${logins}` } }));
        return;
      }
      if (request.url === "/bad-login") response.statusCode = 401;
      const { authorization, cookie, "content-type": type } = request.headers;
      response.end(JSON.stringify({ url: request.url, authorization, cookie, type, body }));
    })();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const OPTIONS = { unique: "u1", timeoutMs: 10_000 };

const login = (name: string, credential: object, path = "/login") =>
  ({ name, call: { method: "POST", path, headers: {}, body: { name } }, credential });

const PACK = RequestPack.parse({
  version: 1, source: "hand_written", normalise: [], skipped: [],
  logins: [
    login("cookie", { from: "cookie" }),
    login("token", { from: "body", path: ["auth", "token"], header: "authorization", prefix: "Bearer " }),
    login("lost", { from: "body", path: ["no", "token"], header: "authorization", prefix: "" }),
    login("refused", { from: "cookie" }, "/bad-login"),
    login("plain", { from: "cookie" }, "/echo"),
  ],
  requests: [],
});

function request(change: { path?: string; body?: unknown; login?: string }): RecordedRequest {
  const { path = "/echo", body = null, login: name = null } = change;
  return {
    request: "R", kind: "read", ordered: false, login: name, status: 200, response: null, sql: [],
    call: { method: body === null ? "GET" : "POST", path, headers: {}, body: body as RecordedRequest["response"] },
  };
}

async function send(session: ReplaySession, asked: RecordedRequest): Promise<Record<string, unknown>> {
  await session.logIn(asked, OPTIONS);
  const { status, body, ms } = await session.send(asked, OPTIONS);
  expect(status).toBe(200);
  expect(ms).toBeGreaterThan(0);
  return JSON.parse(body.toString()) as Record<string, unknown>;
}

describe("ReplaySession", () => {
  test("puts a new value in place of {{unique}}", async () => {
    const session = new ReplaySession(baseUrl, PACK);
    const answer = await send(session, request({ path: "/echo?key={{unique}}", body: { email: "{{unique}}@x.example", n: 1 } }));
    expect(answer).toMatchObject({ url: "/echo?key=u1", type: "application/json", body: { email: "u1@x.example", n: 1 } });
  });

  test("logs in once for each login, by cookie or token", async () => {
    const session = new ReplaySession(baseUrl, PACK);
    expect(await send(session, request({ login: "cookie" }))).toMatchObject({ cookie: "sid=1; csrf=2" });
    const before = logins;
    const { authorization } = await send(session, request({ login: "token" }));
    expect(authorization).toBe(`Bearer t${before + 1}`);
    expect(await send(session, request({ login: "token" }))).toMatchObject({ authorization });
    expect(await send(session, request({}))).not.toHaveProperty("authorization");
  });

  test.each([
    ["refused", "answered 401"], ["lost", "returned no token at no.token"], ["plain", "set no cookie"],
  ])("refuses the login %s", async (name, reason) => {
    const session = new ReplaySession(baseUrl, PACK);
    await expect(session.logIn(request({ login: name }), OPTIONS)).rejects.toThrow(reason);
    await expect(session.send(request({ login: name }), OPTIONS)).rejects.toThrow("is missing");
  });

  test("tells a timeout from a request that was called off", async () => {
    const session = new ReplaySession(baseUrl, PACK);
    const slow = request({ path: "/slow" });
    await expect(session.send(slow, { unique: "", timeoutMs: 50 })).rejects.toThrow(RequestTimeout);
    const signal = AbortSignal.timeout(50);
    await expect(session.send(slow, { ...OPTIONS, signal })).rejects.not.toThrow(RequestTimeout);
  });
});

describe("normalise", () => {
  const rule = (path: string[], request = "R") => ({ request, path, kind: "timestamp" as const, why: "Changes" });
  const body = Buffer.from(JSON.stringify({ at: "now", empty: null, items: [{ at: 1, id: 7 }, { id: 8 }, null] }));

  test("replaces only the fields that a rule of this request names", () => {
    const rules = [rule(["at"]), rule(["items", "*", "at"]), rule(["empty"]), rule(["none", "at"]), rule(["items"], "Other")];
    expect(normalise("R", 200, body, rules)).toEqual({
      status: 200, body: { at: "<timestamp>", empty: null, items: [{ at: "<timestamp>", id: 7 }, { id: 8 }, null] },
    });
  });

  test("keeps text that is not JSON", () => {
    expect(normalise("R", 500, Buffer.from("Oops"), [rule(["at"])])).toEqual({ status: 500, body: "Oops" });
  });
});
