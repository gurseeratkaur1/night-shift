import { GrowthPlan, type TablePlan } from "./plan.ts";
import type { Column, ForeignKey, Schema, Table } from "./schema.ts";

/** A table without a link to the customers grows only if the app's tests left more rows than this in it. */
const FEW_ROWS = 1000;

export const TIME_TYPES: ReadonlySet<string> = new Set(["timestamptz", "timestamp", "date"]);

export function columnOf(table: Table, name: string): Column {
  return table.columns.find((column) => column.name === name)!;
}

/** Every row must have this link. One empty column is enough to leave a link of several columns open. */
export function isRequired(table: Table, key: ForeignKey): boolean {
  return key.columns.every((column) => columnOf(table, column).notNull);
}

/** A unique key allows each parent only one child through this link. */
export function isOneToOne(table: Table, key: ForeignKey): boolean {
  return table.uniques.some((unique) => unique.columns.every((column) => key.columns.includes(column)));
}

/** The column that says when a row was made. */
export function creationColumn(table: Table): string | null {
  const times = table.columns.filter((column) => TIME_TYPES.has(column.base) && !column.generated);
  const named = /^(date_?)?(created|creation|inserted|placed|occurred|registered|joined|sent|logged)(_?(at|on|date|time))?$/i;
  const found = times.find((column) => named.test(column.name))
    ?? times.find((column) => /^(now\(\)|CURRENT_TIMESTAMP|CURRENT_DATE)/i.test(column.default ?? "") &&
      !/updat|modif|chang|expire|seen/i.test(column.name));
  return found?.name ?? null;
}

/** The tables that reach `target` through foreign keys, without `target` itself. */
function tablesReaching(schema: Schema, target: string, follow: (table: Table, key: ForeignKey) => boolean): Set<string> {
  const reached = new Set([target]);
  for (let grown = true; grown;) {
    grown = false;
    for (const table of schema.values()) {
      if (reached.has(table.name)) continue;
      if (table.foreignKeys.some((key) => reached.has(key.parent) && follow(table, key))) {
        reached.add(table.name);
        grown = true;
      }
    }
  }
  reached.delete(target);
  return reached;
}

/**
 * The table that most others reach. Only links that every row must have count at first: nearly everything reaches a list
 * of countries, but only through a column that may be empty. One-to-one links are extensions of a row, not growth.
 */
export function chooseRoot(schema: Schema): string | null {
  const candidates = [...schema.values()].map((table) => ({
    name: table.name,
    dated: creationColumn(table) === null ? 0 : 1,
    required: tablesReaching(schema, table.name, (child, key) => isRequired(child, key) && !isOneToOne(child, key)).size,
    any: tablesReaching(schema, table.name, (child, key) => !isOneToOne(child, key)).size,
  })).filter((candidate) => candidate.any > 0);
  candidates.sort((a, b) =>
    b.dated - a.dated || b.required - a.required || b.any - a.any || (a.name < b.name ? -1 : 1));
  return candidates[0]?.name ?? null;
}

/** The growth plan that needs no model. */
export function rulesPlan(schema: Schema, chosenRoot?: string): GrowthPlan {
  if (chosenRoot !== undefined && !schema.has(chosenRoot)) throw new Error(`There is no table ${chosenRoot} to use as root`);
  const root = chosenRoot ?? chooseRoot(schema);
  const children = root === null ? new Set<string>() : tablesReaching(schema, root, () => true);
  const tables = [...schema.values()].map((table): TablePlan => {
    const createdColumn = creationColumn(table);
    const grows = createdColumn === null ? "customers" : "customers_and_time";
    const plan = { table: table.name, createdColumn, generators: {} };
    if (table.name === root) return { ...plan, growth: grows, why: "Its rows are the customers" };
    if (children.has(table.name)) return { ...plan, growth: grows, why: `Reaches ${root} through foreign keys` };
    if (table.rows > FEW_ROWS && createdColumn !== null) {
      return { ...plan, growth: "customers_and_time", why: `No link to customers, but ${table.rows} rows with a date` };
    }
    return { ...plan, growth: "fixed", why: "No link to customers, and few rows" };
  });
  return { version: 1, source: "rules", root, tables };
}

/** Checks a plan against the real tables. Tables that it leaves out follow the rules. */
export function completePlan(plan: GrowthPlan, schema: Schema): GrowthPlan {
  if (plan.root !== null && !schema.has(plan.root)) throw new Error(`The plan's root ${plan.root} does not exist`);
  const planned = new Map<string, TablePlan>();
  for (const each of plan.tables) {
    const table = schema.get(each.table);
    if (table === undefined) throw new Error(`The plan names a table ${each.table} that does not exist`);
    if (planned.has(each.table)) throw new Error(`The plan names the table ${each.table} twice`);
    if (each.createdColumn !== null) {
      const column = table.columns.find(({ name }) => name === each.createdColumn);
      if (column === undefined || !TIME_TYPES.has(column.base) || column.generated) {
        throw new Error(`${each.table}.${each.createdColumn} is not a date column`);
      }
    }
    checkGenerators(table, each.generators);
    planned.set(each.table, each);
  }
  const rules = rulesPlan(schema, plan.root ?? undefined);
  return GrowthPlan.parse({
    ...plan, root: rules.root, tables: rules.tables.map((table) => planned.get(table.table) ?? table),
  });
}

/** Keys that link tables, and columns that the database computes, are never up to a plan. */
export function checkGenerators(table: Table, generators: TablePlan["generators"]): void {
  const linked = new Set(table.foreignKeys.flatMap((key) => key.columns));
  const usable = (name: string): boolean =>
    table.columns.some((column) => column.name === name && !column.generated) && !linked.has(name);
  for (const [column, generator] of Object.entries(generators)) {
    if (!usable(column)) throw new Error(`The plan cannot fill ${table.name}.${column}`);
    if (generator.type === "copy" && (!usable(generator.column) || generator.column in generators)) {
      throw new Error(`The plan cannot copy ${table.name}.${generator.column}`);
    }
  }
}

export interface FillOrder {
  /** Parents before children. */
  order: string[];
  /** Links that start as null and are filled at the end, because they close a circle. */
  deferred: ReadonlySet<ForeignKey>;
  /** Tables in a circle that no empty link can open, with the reason. */
  blocked: ReadonlyMap<string, string>;
}

export function fillOrder(schema: Schema): FillOrder {
  const order: string[] = [];
  const deferred = new Set<ForeignKey>();
  const blocked = new Map<string, string>();
  const waiting = new Map(schema);
  const open = (table: Table): ForeignKey[] =>
    table.foreignKeys.filter((key) => key.parent !== table.name && waiting.has(key.parent) && !deferred.has(key));

  while (waiting.size > 0) {
    const ready = [...waiting.values()].filter((table) => open(table).length === 0);
    if (ready.length > 0) {
      for (const table of ready) {
        order.push(table.name);
        waiting.delete(table.name);
      }
      continue;
    }
    // Every table that is left is in a circle, or waits for one.
    const reach = (from: string): Set<string> => {
      const seen = new Set<string>();
      const next = [from];
      for (let name = next.pop(); name !== undefined; name = next.pop()) {
        for (const key of open(waiting.get(name)!)) {
          if (!seen.has(key.parent)) {
            seen.add(key.parent);
            next.push(key.parent);
          }
        }
      }
      return seen;
    };
    const start = [...waiting.values()].find((table) => reach(table.name).has(table.name))!;
    const circle = [...waiting.values()].filter((table) =>
      reach(start.name).has(table.name) && reach(table.name).has(start.name));
    const names = new Set(circle.map((table) => table.name));
    const optional = circle.flatMap((table) => open(table).filter((key) => names.has(key.parent) && !isRequired(table, key)));
    if (optional[0] !== undefined) {
      deferred.add(optional[0]);
      continue;
    }
    for (const table of circle) {
      blocked.set(table.name, `it is in a circle of required links: ${[...names].join(", ")}`);
      order.push(table.name);
      waiting.delete(table.name);
    }
  }
  return { order, deferred, blocked };
}
