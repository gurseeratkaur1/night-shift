import { RequestInfo } from "@gp/contracts";
import { z } from "zod";

/**
 * `{{unique}}` in the path or the body stands for a value that no other replay uses. A recorded write needs it where the
 * database allows a value only once, because the recorded value is already there.
 */
const HttpCall = z.strictObject({
  method: z.string().regex(/^[A-Z]+$/),
  path: z.string().startsWith("/"),
  headers: z.record(z.string(), z.string()),
  body: z.json(),
});
export type HttpCall = z.infer<typeof HttpCall>;

/** How to log in again. Tokens expire, so the token itself is never stored. */
export const Login = z.strictObject({
  name: z.string().min(1),
  call: HttpCall,
  credential: z.discriminatedUnion("from", [
    z.strictObject({ from: z.literal("cookie") }),
    z.strictObject({
      from: z.literal("body"),
      path: z.array(z.string()).min(1),
      header: z.string().min(1),
      prefix: z.string(), // "Bearer ", or ""
    }),
  ]),
});
export type Login = z.infer<typeof Login>;

/** One recorded call. `request` is its name in the contracts, such as `GET /orders/:id`. */
export const RecordedRequest = RequestInfo.extend({
  call: HttpCall,
  login: z.string().nullable(),
  status: z.int().min(100).max(599),
  response: z.json(), // null in a pack written by hand
  sql: z.array(z.string()),
});
export type RecordedRequest = z.infer<typeof RecordedRequest>;

/** A response field that differs between two replays on identical copies. Every other difference counts. */
export const NormalisingRule = z.strictObject({
  request: z.string(),
  path: z.array(z.string()).min(1), // "*" stands for every item of a list
  kind: z.enum(["timestamp", "generated_id", "token"]),
  why: z.string().min(1),
});
export type NormalisingRule = z.infer<typeof NormalisingRule>;

export const RequestPack = z.strictObject({
  version: z.literal(1),
  source: z.enum(["hand_written", "harvested"]),
  logins: z.array(Login),
  requests: z.array(RecordedRequest),
  normalise: z.array(NormalisingRule),
  skipped: z.array(z.strictObject({ request: z.string(), why: z.string().min(1) })),
}).superRefine((pack, context) => {
  const logins = new Set(pack.logins.map((login) => login.name));
  pack.requests.forEach(({ login }, index) => {
    if (login !== null && !logins.has(login)) {
      context.addIssue({
        code: "custom", path: ["requests", index, "login"], message: `no login is named ${login}`,
      });
    }
  });
});
export type RequestPack = z.infer<typeof RequestPack>;
