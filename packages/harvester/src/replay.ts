import type { HttpCall, Login, NormalisingRule, RecordedRequest, RequestPack } from "./pack.ts";

/** Stands for a value that no earlier replay used, inside a path or a body. */
const UNIQUE = "{{unique}}";

export interface Answer {
  status: number;
  body: unknown;
}

/** The answer did not arrive in time. */
export class RequestTimeout extends Error {}

export interface SendOptions {
  /** Takes the place of `{{unique}}`. */
  unique: string;
  timeoutMs: number;
  /** Ends the request early, for example at a deadline. */
  signal?: AbortSignal | undefined;
}

/** Sends the requests of a pack to one running app. It logs in again, because recorded tokens expire. */
export class ReplaySession {
  readonly #baseUrl: string;
  readonly #pack: RequestPack;
  readonly #credentials = new Map<string, Record<string, string>>();

  constructor(baseUrl: string, pack: RequestPack) {
    this.#baseUrl = baseUrl;
    this.#pack = pack;
  }

  /** Logs in for this request, unless that was done before. Call it before anything is counted or timed. */
  async logIn(request: RecordedRequest, options: SendOptions): Promise<void> {
    if (request.login === null || this.#credentials.has(request.login)) return;
    const login = this.#pack.logins.find(({ name }) => name === request.login)!; // The pack was checked for this.
    const response = await this.#fetch(login.call, {}, options);
    if (!response.ok) throw new Error(`The login ${login.name} answered ${response.status}`);
    this.#credentials.set(login.name, credentialOf(login, response, await response.json()));
  }

  /** Sends one request. `ms` runs until the whole answer has arrived. */
  async send(request: RecordedRequest, options: SendOptions): Promise<{ status: number; body: Buffer; ms: number }> {
    const credentials = request.login === null ? {} : this.#credentials.get(request.login);
    if (credentials === undefined) throw new Error(`The login ${request.login} is missing`);
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const started = performance.now();
    try {
      const signal = options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);
      const response = await this.#fetch(request.call, credentials, { ...options, signal });
      const body = Buffer.from(await response.arrayBuffer());
      return { status: response.status, body, ms: performance.now() - started };
    } catch (error) {
      if (!timeout.aborted) throw error;
      throw new RequestTimeout(`${request.request} did not answer in ${options.timeoutMs} ms`, { cause: error });
    }
  }

  #fetch(call: HttpCall, credentials: Record<string, string>, { unique, signal }: SendOptions): Promise<Response> {
    const headers: Record<string, string> = { ...call.headers, ...credentials };
    const init: RequestInit = { method: call.method, headers, redirect: "manual", signal: signal ?? null };
    if (call.body !== null) {
      headers["content-type"] ??= "application/json";
      init.body = JSON.stringify(call.body).replaceAll(UNIQUE, unique);
    }
    return fetch(this.#baseUrl + call.path.replaceAll(UNIQUE, encodeURIComponent(unique)), init);
  }
}

function credentialOf({ name, credential }: Login, response: Response, body: unknown): Record<string, string> {
  if (credential.from === "cookie") {
    const cookies = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
    if (cookies.length === 0) throw new Error(`The login ${name} set no cookie`);
    return { cookie: cookies.join("; ") };
  }
  const token = credential.path.reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], body);
  if (typeof token !== "string") throw new Error(`The login ${name} returned no token at ${credential.path.join(".")}`);
  return { [credential.header]: credential.prefix + token };
}

/** The answer without the fields that the pack's rules name. Text that is not JSON stays text. */
export function normalise(request: string, status: number, body: Buffer, rules: readonly NormalisingRule[]): Answer {
  const text = body.toString("utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = text;
  }
  for (const rule of rules) {
    if (rule.request === request) replaceAt(value, rule.path, `<${rule.kind}>`);
  }
  return { status, body: value };
}

function replaceAt(value: unknown, [key, ...rest]: string[], placeholder: string): void {
  if (key === undefined || value === null || typeof value !== "object") return;
  const parent = value as Record<string, unknown>;
  for (const name of key === "*" ? Object.keys(parent) : [key]) {
    // A missing or empty field stays as it is, because that is a difference worth seeing.
    if (parent[name] === undefined || parent[name] === null) continue;
    if (rest.length === 0) parent[name] = placeholder;
    else replaceAt(parent[name], rest, placeholder);
  }
}
