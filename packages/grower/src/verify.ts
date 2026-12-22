import type { ShapedLink } from "./fill.ts";
import type { ForeignKey, Schema, Table } from "./schema.ts";
import type { Shape } from "./shape.ts";
import { quoteIdent, type Client } from "./workspace.ts";

/** Keeps what must still be true after the world was filled. */
export interface Before {
  /** Links without a parent, per guessed link. The database itself vouches for the declared ones. */
  missing: ReadonlyMap<ForeignKey, number>;
}

export async function rememberRows(client: Client, schema: Schema): Promise<Before> {
  await client.query("CREATE SCHEMA gp_before");
  const missing = new Map<ForeignKey, number>();
  for (const [index, table] of [...schema.values()].entries()) {
    await client.query(`CREATE UNLOGGED TABLE gp_before.t_${index} AS
      SELECT t::text AS line, count(*)::int AS rows FROM ${table.sql} t GROUP BY 1`);
    for (const key of table.foreignKeys.filter((each) => each.inferred)) {
      missing.set(key, await missingParents(client, schema, table, key));
    }
  }
  return { missing };
}

/** Throws when a row of the app's tests changed, or when a row points at a parent that does not exist. */
export async function verifyRows(client: Client, schema: Schema, before: Before): Promise<void> {
  for (const [index, table] of [...schema.values()].entries()) {
    const { rows } = await client.query<{ lost: number }>(`
      SELECT count(*)::int AS lost FROM gp_before.t_${index} b LEFT JOIN (
        SELECT t::text AS line, count(*) AS rows FROM ${table.sql} t
        WHERE t::text IN (SELECT line FROM gp_before.t_${index}) GROUP BY 1
      ) a USING (line) WHERE coalesce(a.rows, 0) < b.rows`);
    if (rows[0]!.lost > 0) throw new Error(`${rows[0]!.lost} rows that the app's tests created in ${table.name} have changed`);
    for (const key of table.foreignKeys) {
      const missing = await missingParents(client, schema, table, key);
      if (missing > (before.missing.get(key) ?? 0)) {
        throw new Error(`${missing} rows of ${table.name} point at a ${key.parent} row that does not exist (${key.name})`);
      }
    }
  }
  await client.query("DROP SCHEMA gp_before CASCADE");
}

async function missingParents(client: Client, schema: Schema, table: Table, key: ForeignKey): Promise<number> {
  const set = key.columns.map((column) => `c.${quoteIdent(column)} IS NOT NULL`);
  const same = key.columns.map((column, index) =>
    `p.${quoteIdent(key.parentColumns[index]!)} = c.${quoteIdent(column)}`);
  const { rows } = await client.query<{ missing: number }>(`
    SELECT count(*)::int AS missing FROM ${table.sql} c
    WHERE ${set.join(" AND ")} AND NOT EXISTS (SELECT FROM ${schema.get(key.parent)!.sql} p WHERE ${same.join(" AND ")})`);
  return rows[0]!.missing;
}

/** Moves every sequence past the largest value in its column, and never back. */
export async function moveSequences(client: Client, schema: Schema): Promise<void> {
  const { rows } = await client.query<{ sequence: string; schema: string; table: string; column: string }>(`
    SELECT d.objid::regclass::text AS sequence, n.nspname AS "schema", c.relname AS "table", a.attname AS "column"
    FROM pg_depend d JOIN pg_class s ON s.oid = d.objid AND s.relkind = 'S'
    JOIN pg_class c ON c.oid = d.refobjid JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.refobjsubid
    WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
    UNION
    SELECT s.oid::regclass::text, n.nspname, c.relname, a.attname
    FROM pg_depend d JOIN pg_class s ON s.oid = d.refobjid AND s.relkind = 'S'
    JOIN pg_attrdef f ON f.oid = d.objid JOIN pg_class c ON c.oid = f.adrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = f.adnum
    WHERE d.classid = 'pg_attrdef'::regclass AND d.refclassid = 'pg_class'::regclass`);
  const known = new Set([...schema.values()].flatMap((table) =>
    table.columns.filter((column) => /^(int[248]|numeric)$/.test(column.base)).map((column) => `${table.sql} ${column.name}`)));
  for (const { sequence, schema: namespace, table: name, column } of rows) {
    const table = `${quoteIdent(namespace)}.${quoteIdent(name)}`;
    if (!known.has(`${table} ${column}`)) continue;
    await client.query(`
      SELECT setval('${sequence.replace(/'/g, "''")}'::regclass, m.max::bigint)
      FROM (SELECT max(${quoteIdent(column)}) AS max FROM ${table}) m, ${sequence} s WHERE m.max > s.last_value`);
  }
}

/** Counts the children in the finished database. It knows nothing of how they were made. */
export async function measureShape(client: Client, schema: Schema, link: Omit<ShapedLink, "target">): Promise<Shape> {
  const table = schema.get(link.table)!;
  const columns = link.columns.map(quoteIdent);
  const set = columns.map((column) => `${column} IS NOT NULL`).join(" AND ");
  const { rows } = await client.query<Omit<Shape, "topShare" | "testShare">>(`
    SELECT coalesce(sum(n), 0)::float8 AS children, count(*)::int AS "parentsWithChildren",
           coalesce(percentile_disc(0.5) WITHIN GROUP (ORDER BY n), 0)::int AS p50,
           coalesce(percentile_disc(0.9) WITHIN GROUP (ORDER BY n), 0)::int AS p90,
           coalesce(percentile_disc(0.99) WITHIN GROUP (ORDER BY n), 0)::int AS p99,
           coalesce(max(n), 0)::int AS largest
    FROM (SELECT count(*) AS n FROM ${table.sql} WHERE ${set} GROUP BY ${columns.join(", ")}) x`);
  const shape = rows[0]!;
  let testShare: number | null = null;
  if (link.testKey !== null && shape.children > 0) {
    const same = link.columns.map((name, index) =>
      `${quoteIdent(name)} = $${index + 1}::${table.columns.find((column) => column.name === name)!.type}`);
    const { rows: own } = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${table.sql} WHERE ${same.join(" AND ")}`, link.testKey);
    testShare = own[0]!.n / shape.children;
  }
  return { ...shape, topShare: shape.children === 0 ? 0 : shape.largest / shape.children, testShare };
}

/** The same for two databases that hold the same rows under the same rules. */
export async function hashContent(client: Client, schema: Schema): Promise<string> {
  const parts: string[] = [];
  for (const table of schema.values()) {
    const { rows } = await client.query<{ hash: string }>(`
      SELECT md5(coalesce(string_agg(line, '' ORDER BY line), '')) AS hash FROM (SELECT md5(t::text) AS line FROM ${table.sql} t) x`);
    parts.push(`${table.name} ${rows[0]!.hash}`);
  }
  return parts.join("\n");
}
