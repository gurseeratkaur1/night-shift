import { quoteIdent, type Client } from "./workspace.ts";

export interface Column {
  name: string;
  /** As SQL writes it, such as `character varying(200)`. */
  type: string;
  /** The plain type behind a domain or a length, such as `varchar`. */
  base: string;
  maxLength: number | null;
  notNull: boolean;
  default: string | null;
  generated: boolean;
  /** The values of an enum. */
  labels: string[] | null;
  /** Its type is a domain with a rule of its own. */
  restricted: boolean;
}

export interface ForeignKey {
  name: string;
  columns: string[];
  parent: string;
  parentColumns: string[];
  /** Guessed from the column's name, because the database does not declare it. */
  inferred: boolean;
}

export interface UniqueKey {
  name: string;
  /** Every column that it uses, also inside an expression. */
  columns: string[];
  primary: boolean;
}

export interface Table {
  /** `orders`, or `billing.invoices` outside the schema `public`. */
  name: string;
  /** The quoted name, for SQL. */
  sql: string;
  rows: number;
  columns: Column[];
  primaryKey: string[];
  uniques: UniqueKey[];
  foreignKeys: ForeignKey[];
  checks: { name: string; columns: string[]; definition: string }[];
  /** The app's own triggers. */
  triggers: string[];
  /** Columns that any index uses. */
  indexed: string[];
  indexes: string[];
  partitioned: boolean;
}

export type Schema = Map<string, Table>;

/** Tables of the app. A partition is reached through its parent, and an extension owns its own tables. */
const TABLES = `
  SELECT c.oid::int AS id, n.nspname AS schema, c.relname AS name, c.relkind = 'p' AS partitioned
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
    AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'gp_work')
    AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
  ORDER BY n.nspname, c.relname`;

const COLUMNS = `
  SELECT a.attrelid::int AS id, a.attnum::int AS number, a.attname AS name,
         format_type(a.atttypid, a.atttypmod) AS type, b.typname AS base,
         CASE WHEN b.typname IN ('varchar', 'bpchar') AND m.typmod > 4 THEN m.typmod - 4 END AS "maxLength",
         a.attnotnull OR t.typnotnull AS "notNull",
         CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS "default",
         a.attgenerated <> '' AS generated,
         EXISTS (SELECT FROM pg_constraint k WHERE k.contypid = t.oid AND k.contype = 'c') AS restricted,
         (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = b.oid) AS labels
  FROM pg_attribute a
  JOIN pg_type t ON t.oid = a.atttypid
  JOIN pg_type b ON b.oid = CASE WHEN t.typtype = 'd' THEN t.typbasetype ELSE t.oid END
  CROSS JOIN LATERAL (SELECT CASE WHEN t.typtype = 'd' THEN t.typtypmod ELSE a.atttypmod END AS typmod) m
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attrelid = ANY ($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attrelid, a.attnum`;

const CONSTRAINTS = `
  SELECT conrelid::int AS id, conname AS name, contype AS kind, conkey::int[] AS columns, confrelid::int AS parent,
         confkey::int[] AS "parentColumns", pg_get_constraintdef(oid) AS definition
  FROM pg_constraint WHERE conrelid = ANY ($1::oid[]) AND contype IN ('f', 'c') ORDER BY conrelid, conname`;

const INDEXES = `
  SELECT i.indrelid::int AS id, c.relname AS name, i.indisunique AS "unique", i.indisprimary AS "primary",
         (string_to_array(i.indkey::text, ' ')::int[])[1:i.indnkeyatts] AS columns,
         pg_get_expr(i.indexprs, i.indrelid) AS expressions, pg_get_indexdef(i.indexrelid) AS definition
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
  WHERE i.indrelid = ANY ($1::oid[]) ORDER BY i.indrelid, c.relname`;

const TRIGGERS = `
  SELECT tgrelid::int AS id, tgname AS name FROM pg_trigger
  WHERE tgrelid = ANY ($1::oid[]) AND NOT tgisinternal AND tgenabled <> 'D' ORDER BY tgrelid, tgname`;

/** Reads the tables of a database, their rules and how many rows they have. */
export async function readSchema(client: Client): Promise<Schema> {
  const { rows: tables } = await client.query<{
    id: number; schema: string; name: string; partitioned: boolean;
  }>(TABLES);
  const ids = tables.map((table) => table.id);
  const grouped = async <T extends { id: number }>(sql: string): Promise<Map<number, T[]>> => {
    const { rows } = await client.query<T>(sql, [ids]);
    const groups = new Map<number, T[]>();
    for (const row of rows) {
      const group = groups.get(row.id);
      if (group === undefined) groups.set(row.id, [row]);
      else group.push(row);
    }
    return groups;
  };
  const columns = await grouped<Column & { id: number; number: number }>(COLUMNS);
  const constraints = await grouped<{
    id: number; name: string; kind: "f" | "c"; columns: number[] | null;
    parent: number; parentColumns: number[]; definition: string;
  }>(CONSTRAINTS);
  const indexes = await grouped<{
    id: number; name: string; unique: boolean; primary: boolean; columns: number[];
    expressions: string | null; definition: string;
  }>(INDEXES);
  const triggers = await grouped<{ id: number; name: string }>(TRIGGERS);

  const names = new Map(tables.map((table) => [
    table.id, table.schema === "public" ? table.name : `${table.schema}.${table.name}`,
  ]));
  const columnName = (id: number, number: number): string =>
    columns.get(id)!.find((column) => column.number === number)!.name;

  const schema: Schema = new Map();
  for (const { id, schema: namespace, name, partitioned } of tables) {
    const own = (columns.get(id) ?? []).map((column): Column => ({
      name: column.name, type: column.type, base: column.base, maxLength: column.maxLength, notNull: column.notNull,
      default: column.default, generated: column.generated, labels: column.labels, restricted: column.restricted,
    }));
    const keys = (indexes.get(id) ?? []).map((index) => ({
      ...index,
      columns: [...new Set([
        ...index.columns.filter((number) => number > 0).map((number) => columnName(id, number)),
        ...own.map((column) => column.name).filter((column) => mentions(index.expressions, column)),
      ])],
    }));
    const rules = constraints.get(id) ?? [];
    const sql = `${quoteIdent(namespace)}.${quoteIdent(name)}`;
    const { rows } = await client.query<{ rows: number }>(`SELECT count(*)::int AS rows FROM ${sql}`);
    schema.set(names.get(id)!, {
      name: names.get(id)!,
      sql,
      rows: rows[0]!.rows,
      columns: own,
      primaryKey: keys.find((key) => key.primary)?.columns ?? [],
      uniques: keys.filter((key) => key.unique).map((key) => ({
        name: key.name, columns: key.columns, primary: key.primary,
      })),
      foreignKeys: rules.filter((rule) => rule.kind === "f" && names.has(rule.parent)).map((rule) => ({
        name: rule.name,
        columns: rule.columns!.map((number) => columnName(id, number)),
        parent: names.get(rule.parent)!,
        parentColumns: rule.parentColumns.map((number) => columnName(rule.parent, number)),
        inferred: false,
      })),
      checks: rules.filter((rule) => rule.kind === "c").map((rule) => ({
        name: rule.name,
        columns: (rule.columns ?? []).map((number) => columnName(id, number)),
        definition: rule.definition,
      })),
      triggers: (triggers.get(id) ?? []).map((trigger) => trigger.name),
      indexed: [...new Set(keys.flatMap((key) => key.columns))],
      indexes: keys.map((key) => key.definition),
      partitioned,
    });
  }
  inferLinks(schema);
  return schema;
}

function mentions(expression: string | null, column: string): boolean {
  if (expression === null) return false;
  const name = column.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(String.raw`(?<![\w"])"?${name}"?(?![\w"])`).test(expression);
}

const plain = (name: string): string => name.replace(/^.*\./, "").replace(/_/g, "").toLowerCase();

/** Some apps declare no foreign keys. A column named after another table's key is then taken as a link to it. */
function inferLinks(schema: Schema): void {
  const keys = new Map<string, Table[]>();
  for (const table of schema.values()) {
    const [key, ...more] = table.primaryKey;
    if (key === undefined || more.length > 0) continue;
    const name = plain(table.name);
    const names = new Set([`${name}id`, `${name.replace(/s$/, "")}id`, `${name.replace(/ies$/, "y")}id`]);
    // A key called plain "id", or "name" or "code", says nothing about its table.
    if (/.id$/.test(plain(key))) names.add(plain(key));
    for (const each of names) keys.set(each, [...keys.get(each) ?? [], table]);
  }
  for (const table of schema.values()) {
    const linked = new Set(table.foreignKeys.flatMap((key) => key.columns));
    for (const column of table.columns) {
      const [parent, ...others] = keys.get(plain(column.name)) ?? [];
      if (parent === undefined || others.length > 0 || linked.has(column.name) || column.generated) continue;
      if (table.primaryKey.length === 1 && table.primaryKey[0] === column.name) continue;
      const target = parent.columns.find((each) => each.name === parent.primaryKey[0])!;
      if (target.base !== column.base) continue;
      table.foreignKeys.push({
        name: `${table.name}.${column.name}`, columns: [column.name],
        parent: parent.name, parentColumns: [target.name], inferred: true,
      });
    }
  }
}
