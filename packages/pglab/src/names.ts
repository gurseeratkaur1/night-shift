import pg from "pg";

/** The one place where identifiers are quoted for SQL. */
export function quoteIdent(name: string): string {
  return pg.escapeIdentifier(name);
}

/** Every database we create, connect to or drop is named gp_*. Postgres cuts names at 63 bytes. */
export function assertOurDatabase(name: string): void {
  if (!/^gp_[a-z0-9_]{1,60}$/.test(name)) {
    throw new Error(
      `Refusing database ${JSON.stringify(name)}. Names must match gp_[a-z0-9_]+, up to 63 characters`,
    );
  }
}

export function assertLoopback(url: URL): void {
  if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new Error(`Refusing host ${JSON.stringify(url.hostname)}. Only 127.0.0.1 and localhost are allowed`);
  }
  // The driver lets these query parameters replace the host that was just checked.
  for (const key of ["host", "hostaddr"]) {
    if (url.searchParams.has(key)) throw new Error(`Refusing a database URL with a ${key} parameter`);
  }
}
