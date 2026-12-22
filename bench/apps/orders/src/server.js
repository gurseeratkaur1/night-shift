import { createServer } from "node:http";
import { pool } from "./db.js";
import { HttpError, ok, readJson } from "./http.js";
import { findRoute } from "./routes.js";

/** What the database refused, and the HTTP status for it. */
const DATABASE_ERRORS = {
  23502: 400, // not null
  23503: 400, // foreign key
  23505: 409, // unique
  23514: 400, // check
  "22P02": 400, // not a valid value for the type
  22001: 400, // too long
  22003: 400, // out of range
  22007: 400, // not a valid date
};

async function answer(request) {
  const url = new URL(request.url, "http://localhost");
  if (request.method === "GET" && url.pathname === "/health") return ok({ status: "ok" });
  const route = findRoute(request.method, url.pathname);
  if (route === undefined) throw new HttpError(404, "no such endpoint");
  const body = await readJson(request);
  return route.handler({ params: route.params, query: url.searchParams, body });
}

function failure(error) {
  const status = error.status ?? DATABASE_ERRORS[error.code] ?? 500;
  if (status === 500) console.error(error);
  return { status, body: { error: status === 500 ? "internal error" : error.message } };
}

const server = createServer(async (request, response) => {
  const { status, body } = await answer(request).catch(failure);
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
});

server.listen(Number(process.env.PORT ?? 3000), "127.0.0.1", () => {
  console.log(`listening on port ${server.address().port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => pool.end());
    server.closeIdleConnections();
  });
}
