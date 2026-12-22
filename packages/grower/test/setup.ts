import { type Client, type Server } from "../src/workspace.ts";

export { startServer, type Client, type Server } from "../src/workspace.ts";
export { buildWorld } from "../src/index.ts";

export async function withClient<T>(server: Server, database: string, use: (client: Client) => Promise<T>): Promise<T> {
  const client = await server.connect(database);
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

export async function createSource(server: Server, name: string, sql: string): Promise<void> {
  await server.createDatabase(name);
  await withClient(server, name, (client) => client.query(sql));
}

/** Lets Postgres check every rule again on all rows. Links of new rows were not checked one by one. */
export async function recheckRules(client: Client): Promise<number> {
  const { rows } = await client.query<{ table: string; name: string; definition: string }>(`
    SELECT conrelid::regclass::text AS "table", quote_ident(conname) AS name, pg_get_constraintdef(oid) AS definition
    FROM pg_constraint WHERE contype IN ('f', 'c') AND conrelid <> 0 AND conparentid = 0 AND conislocal
      AND connamespace <> 'information_schema'::regnamespace`);
  await client.query("BEGIN");
  for (const { table, name, definition } of rows) {
    await client.query(`ALTER TABLE ${table} DROP CONSTRAINT ${name}, ADD CONSTRAINT ${name} ${definition}`);
  }
  await client.query("ROLLBACK");
  return rows.length;
}
