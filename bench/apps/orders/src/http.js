export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function created(body) {
  return { status: 201, body };
}

export function ok(body) {
  return { status: 200, body };
}

export function idFrom(value, name) {
  if (!/^\d{1,15}$/.test(value ?? "")) throw new HttpError(400, `${name} must be a number`);
  return Number(value);
}

/** The only row of a result, or a 404. */
export function one({ rows }, what) {
  if (rows.length === 0) throw new HttpError(404, `${what} not found`);
  return rows[0];
}

export async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (chunks.length === 0) return {};
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "the body is not valid JSON");
  }
  if (body === null || typeof body !== "object") throw new HttpError(400, "the body must be an object");
  return body;
}
