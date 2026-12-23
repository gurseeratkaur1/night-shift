import type { Layout, PlannedLink } from "./layout.ts";
import type { Generator, TablePlan } from "./plan.ts";
import { saltFrom } from "./random.ts";
import { TIME_TYPES } from "./rules.ts";
import type { Column, Schema, Table } from "./schema.ts";
import type { Variant } from "./shape.ts";
import { quoteIdent, type World } from "./workspace.ts";

// The SQL that gives each column its value. In these expressions
//   r   is the new row: n (its number), at (its time), g (what random picks depend on)
//   d   is a row of the app's tests to copy from, and d2 is another one
//   l0… are the parents, in the order of the layout's links.

const TEXT: ReadonlySet<string> = new Set(["text", "varchar", "bpchar", "citext"]);
const WHOLE: ReadonlySet<string> = new Set(["int2", "int4", "int8"]);
const NUMBERS: ReadonlySet<string> = new Set([...WHOLE, "numeric", "float4", "float8"]);
/** Fewer different values than this are taken for codes, and copied as they are. */
const VARIED = 5;
const BLANK_SHARE = 0.5;
const LONG = 8000;
/** An index entry has room for about 2,700 bytes. */
const LONG_IN_INDEX = 2000;

export interface ValueContext {
  table: Table;
  plan: TablePlan;
  layout: Layout;
  world: World;
  special: Variant | null;
  seed: number;
  /** False when the table was empty, so that its example rows are made up. */
  realDonors: boolean;
  donors: string;
  donorCount: number;
  /** Different values per column among the example rows. */
  different: ReadonlyMap<string, number>;
  /** The largest existing value of each distinct number column. */
  maxima: ReadonlyMap<string, string>;
  /** The start of the period that the world covers, as SQL. */
  start: string;
  existing: number;
  /** Adds a value to the statement's parameters and returns its placeholder. */
  bind: (value: string) => string;
}

const rnd = (context: ValueContext, ...parts: string[]): string =>
  `gp_work.rnd(r.g, ${saltFrom(context.seed, context.table.name, ...parts)})`;

/** Which example row a new row copies. */
export function donorPick(context: ValueContext, which: "d" | "d2"): string {
  // Equal places in the row of children give equal rows, so that totals tie as well.
  if (context.special === "ties") return `1 + (r.g % ${context.donorCount})::int`;
  return `1 + floor(${rnd(context, "donor", which)} * ${context.donorCount})::int`;
}

/** The value of every column that new rows set, by column name. */
export function columnValues(context: ValueContext): Map<string, string> {
  const { table, plan, layout } = context;
  const values = new Map<string, string>();
  const linkOf = new Map(layout.links.flatMap((link, index) =>
    link.columns.map((column) => [column, { link, index }] as const)));

  for (const column of table.columns) {
    if (column.generated) continue;
    const linked = linkOf.get(column.name);
    const generator = plan.generators[column.name];
    let value: string | undefined;
    if (linked !== undefined && linked.link.mode !== "fixed") {
      value = linkValue(context, column, linked.link, linked.index);
    } else if (generator !== undefined && generator.type !== "copy") {
      value = generated(context, column, generator);
    } else {
      value = ownValue(context, column);
    }
    if (value !== undefined) values.set(column.name, `(${value})::${column.type}`);
  }
  for (const [column, generator] of Object.entries(plan.generators)) {
    const source = generator.type === "copy" ? values.get(generator.column) : undefined;
    if (source !== undefined) {
      values.set(column, `(${source})::${table.columns.find((each) => each.name === column)!.type}`);
    }
  }
  return values;
}

function linkValue(context: ValueContext, column: Column, link: PlannedLink, index: number): string {
  if (link.mode === "later" || link.mode === "empty") return "NULL";
  const parentColumn = link.key.parentColumns[link.key.columns.indexOf(column.name)]!;
  const value = `l${index}.${quoteIdent(`k:${parentColumn}`)}`;
  if (link.mode === "lead" || column.notNull) return value;
  return `CASE WHEN ${blankLink(context, link)} THEN NULL ELSE ${value} END`;
}

/** Is this link empty in this row? The app's tests decide how often, except where the world is about blanks. */
function blankLink(context: ValueContext, link: PlannedLink): string {
  if (link.required) return "false";
  if (context.special === "blanks") return `${rnd(context, "blank", link.key.name)} < ${BLANK_SHARE}`;
  if (context.world === "awkward" || !context.realDonors) return "false";
  return link.columns.map((name) => `d.${quoteIdent(name)} IS NULL`).join(" OR ");
}

function generated(context: ValueContext, column: Column, generator: Exclude<Generator, { type: "copy" }>): string {
  switch (generator.type) {
    case "pattern":
      return `replace(${context.bind(generator.pattern)}, '{n}', r.n::text)`;
    case "range": {
      const [min, max] = [context.bind(String(generator.min)), context.bind(String(generator.max))];
      const value = `${min}::float8 + (${max}::float8 - ${min}::float8) * ${rnd(context, "range", column.name)}`;
      return WHOLE.has(column.base) ? `round((${value})::numeric)` : value;
    }
    case "choice": {
      const values = generator.values.map((value) => context.bind(String(value)));
      return `(ARRAY[${values.join(", ")}])[1 + floor(${rnd(context, "choice", column.name)} * ${values.length})::int]`;
    }
  }
}

function ownValue(context: ValueContext, column: Column): string | undefined {
  const { table, plan, layout, realDonors, special } = context;
  if (!realDonors && madeUp(column, context.start) === undefined) return undefined;
  if (layout.distinct.has(column.name)) return distinctValue(context, column, sourceValue(context, column));
  if (column.name === plan.createdColumn) return "r.at";
  if (TIME_TYPES.has(column.base)) return timeValue(context, column);

  const checked = column.restricted || table.checks.some((check) => check.columns.includes(column.name));
  let value = sourceValue(context, column);
  const different = context.different.get(column.name) ?? 0;
  if (
    TEXT.has(column.base) && !checked && special !== "duplicates" && realDonors &&
    different >= VARIED && different === context.donorCount
  ) {
    // Every example has its own value, so it names the row. Repeated names are a special case of their own.
    value = distinctValue(context, column, value);
  }
  if (column.notNull || checked) return value;
  if (special === "blanks") {
    // All columns of one link are blank together.
    const link = layout.links.find((each) => each.columns.includes(column.name));
    return `CASE WHEN ${rnd(context, "blank", link?.key.name ?? column.name)} < ${BLANK_SHARE} THEN NULL ELSE ${value} END`;
  }
  return value;
}

/** What an example row holds, varied or lengthened where the world asks for it. */
function sourceValue(context: ValueContext, column: Column): string {
  const { table, layout, special, world, realDonors, donors } = context;
  const name = quoteIdent(column.name);
  const fixedLink = layout.links.some((link) => link.columns.includes(column.name));
  const checks = table.checks.filter((check) => check.columns.includes(column.name));
  let value = `d.${name}`;
  if (world === "awkward" && !column.notNull && checks.length === 0) {
    // Blanks are a special case of their own, so the other variants fill them where the tests show a value to use.
    value = `coalesce(${value}, (SELECT x.${name} FROM ${donors} x WHERE x.${name} IS NOT NULL ORDER BY x.gp_d LIMIT 1))`;
  }
  if (fixedLink || column.labels !== null) return value;

  const single = checks.every((check) => check.columns.length === 1);
  if (NUMBERS.has(column.base) && realDonors && single && special !== "ties" && (context.different.get(column.name) ?? 0) >= VARIED) {
    // A value between two examples stays inside every simple limit.
    const between = `d.${name} + (d2.${name} - d.${name})::float8 * ${rnd(context, "between", column.name)}`;
    return `coalesce(${WHOLE.has(column.base) ? `round((${between})::numeric)` : between}, ${value})`;
  }
  if (TEXT.has(column.base) && special === "long_text" && checks.length === 0 && !column.restricted) {
    const length = column.maxLength ?? (table.indexed.includes(column.name) ? LONG_IN_INDEX : LONG);
    return `CASE WHEN r.g % 5 = 0 AND position('@' in ${value}) = 0
      THEN left(${value} || repeat(' ' || md5(r.g::text), ${Math.ceil(length / 33)}), ${length}) ELSE ${value} END`;
  }
  return value;
}

/** Other dates keep their distance to the row's creation. A missing date often means "not yet", so it stays missing. */
function timeValue({ plan, realDonors }: ValueContext, column: Column): string {
  const name = `d.${quoteIdent(column.name)}`;
  if (!realDonors) return column.notNull ? "r.at" : "NULL";
  if (plan.createdColumn === null) return name;
  const created = `d.${quoteIdent(plan.createdColumn)}`;
  return `coalesce(${name}::timestamptz + (r.at - ${created}::timestamptz), ${name}::timestamptz)`;
}

function distinctValue(context: ValueContext, column: Column, value: string): string {
  const { base, maxLength } = column;
  const step = `(r.n - ${context.existing})`;
  let result: string;
  if (WHOLE.has(base) || base === "numeric") {
    result = `${context.maxima.get(column.name) ?? "0"}::numeric + ${step}`;
  } else if (base === "uuid") {
    result = `md5('${saltFrom(context.seed, context.table.name, column.name)}' || r.n)::uuid`;
  } else if (base === "bytea") {
    result = `decode(md5('${saltFrom(context.seed, context.table.name, column.name)}' || r.n), 'hex')`;
  } else if (TIME_TYPES.has(base)) {
    result = `${context.start} + r.n * interval '${base === "date" ? "1 day" : "1 second"}'`;
  } else {
    const text = `(${value})::text`;
    const cut = (part: string, used: string): string =>
      maxLength === null ? part : `left(${part}, greatest(0, ${maxLength} - length(${used})))`;
    const domain = `'@' || split_part(${text}, '@', 2)`;
    // An address keeps its domain, so the number goes in front of it.
    result = `CASE WHEN position('@' in ${text}) > 1
      THEN ${cut(`split_part(${text}, '@', 1)`, `'-' || r.n || ${domain}`)} || '-' || r.n || ${domain}
      ELSE ${cut(text, "'-' || r.n")} || '-' || r.n END`;
  }
  return column.notNull ? result : `CASE WHEN (${value}) IS NULL THEN NULL ELSE ${result} END`;
}

/** A default that is a plain value. One that calls a function could differ from run to run. */
const PLAIN_DEFAULT = /^(?:'(?:[^']|'')*'|-?\d+(?:\.\d+)?|true|false)(?:::[\w". [\](),]+)?$/;

/** An example value by type, for a table without rows. `g` counts the examples. Undefined when we know no value. */
export function madeUp(column: Column, start: string): string | undefined {
  const { base, labels, name } = column;
  const label = name.replace(/'/g, "''");
  if (column.default !== null && PLAIN_DEFAULT.test(column.default)) return column.default;
  if (labels !== null) {
    const values = labels.map((value) => `'${value.replace(/'/g, "''")}'`);
    return `(ARRAY[${values.join(", ")}])[1 + (g - 1) % ${labels.length}]`;
  }
  if (TEXT.has(base)) return /mail/i.test(name) ? `'${label}' || g || '@example.com'` : `'${label} ' || g`;
  if (NUMBERS.has(base)) return "g";
  if (TIME_TYPES.has(base)) return start;
  if (base.startsWith("_")) return "'{}'";
  switch (base) {
    case "bool": return "g % 2 = 0";
    case "uuid": return `md5('${label}' || g)`;
    case "json": case "jsonb": return "'{}'";
    case "bytea": return "''";
    case "inet": case "cidr": return "'127.0.0.1'";
    case "interval": return "'1 day'";
    case "time": case "timetz": return "'12:00'";
    default: return undefined;
  }
}

/** Why a made-up row is impossible, or undefined when it is possible. */
export function missingExample(table: Table, links: PlannedLink[], start: string): string | undefined {
  const linked = new Set(links.flatMap((link) => link.columns));
  const column = table.columns.find((each) =>
    each.notNull && each.default === null && !each.generated && !linked.has(each.name) && madeUp(each, start) === undefined);
  return column && `no example value is known for ${column.name} (${column.type})`;
}

/** The columns that children, or links filled at the end, need to point at a row. */
export function keyColumns(schema: Schema, table: Table): string[] {
  const used = [...schema.values()].flatMap((child) => child.foreignKeys)
    .filter((key) => key.parent === table.name).flatMap((key) => key.parentColumns);
  return [...new Set([...table.primaryKey, ...used])];
}
