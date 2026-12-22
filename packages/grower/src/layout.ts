import { isOneToOne, isRequired } from "./rules.ts";
import type { ForeignKey, Table } from "./schema.ts";

/**
 * How a new row gets its parent through one foreign key.
 * - `lead`: the world's shape decides. Each table has at most one such link.
 * - `owner`: a parent of the same customer, in turn.
 * - `pair`: any new parent, never twice for one lead parent. `one`: any new parent, never twice at all.
 * - `self`: an earlier row of the same customer.
 * - `fixed`: the parent does not grow, so the link is copied like an ordinary column.
 * - `later`: closes a circle, so it is filled at the end. `empty`: stays null.
 */
export type LinkMode = "lead" | "owner" | "pair" | "one" | "self" | "fixed" | "later" | "empty";

export interface PlannedLink {
  key: ForeignKey;
  mode: LinkMode;
  /** The columns that this link sets. Another link may already have set some of its columns. */
  columns: string[];
  required: boolean;
}

export interface Layout {
  /** The lead comes first, if there is one. */
  links: PlannedLink[];
  /** Columns that get a different value in every new row. */
  distinct: ReadonlySet<string>;
  /** The most children for one lead parent. */
  cap: number;
  /** The most new rows. */
  rowCap: number;
}

/** What has become of a parent table by now. */
export interface ParentState { rows: number; newRows: number; grew: boolean }

export interface LayoutContext {
  root: string | null;
  parents: ReadonlyMap<string, ParentState>;
  deferred: ReadonlySet<ForeignKey>;
  /** Tables that the plan wants to grow. */
  growing: ReadonlySet<string>;
}

const DISTINCT_TYPES = [
  "text", "varchar", "bpchar", "citext", "uuid", "int8", "int4", "numeric", "int2", "bytea", "timestamptz", "timestamp", "date",
];

/** Throws with the reason when the table cannot be grown. */
export function planLayout(table: Table, context: LayoutContext): Layout {
  const lead = chooseLead(table, context);
  if (lead === undefined && table.name !== context.root) {
    const failed = table.foreignKeys.find((key) => key.parent !== table.name && context.growing.has(key.parent));
    if (failed !== undefined) throw new Error(`its parent ${failed.parent} was not grown`);
  }
  const taken = new Set<string>();
  const keys = lead === undefined ? table.foreignKeys : [lead, ...table.foreignKeys.filter((key) => key !== lead)];
  const links = keys.map((key): PlannedLink => {
    const columns = key.columns.filter((column) => !taken.has(column));
    columns.forEach((column) => taken.add(column));
    return { key, columns, required: isRequired(table, key), mode: key === lead ? "lead" : modeOf(table, key, context) };
  }).filter((link) => link.columns.length > 0);

  const layout = { links, distinct: new Set<string>(), cap: Infinity, rowCap: Infinity };
  // Smaller keys first: a column that they make distinct also satisfies the larger ones.
  for (const unique of [...table.uniques].sort((a, b) => a.columns.length - b.columns.length)) {
    satisfy(table, unique, layout, context);
  }
  return layout;
}

function chooseLead(table: Table, { parents, root, deferred }: LayoutContext): ForeignKey | undefined {
  const score = (key: ForeignKey): number =>
    (isOneToOne(table, key) ? 0 : 4) + (key.parent === root ? 0 : 2) + (isRequired(table, key) ? 0 : 1);
  return table.foreignKeys
    .filter((key) => key.parent !== table.name && !deferred.has(key) && parents.get(key.parent)?.grew === true)
    .sort((a, b) => score(a) - score(b))[0];
}

function modeOf(table: Table, key: ForeignKey, { parents, deferred }: LayoutContext): LinkMode {
  if (key.parent === table.name) return "self";
  if (deferred.has(key)) return "later";
  const parent = parents.get(key.parent);
  if (parent?.grew === true) return "owner";
  if ((parent?.rows ?? 0) > 0) return "fixed";
  if (isRequired(table, key)) throw new Error(`its parent ${key.parent} has no rows`);
  return "empty";
}

function satisfy(
  table: Table, unique: Table["uniques"][number],
  layout: { links: PlannedLink[]; distinct: Set<string>; cap: number; rowCap: number },
  { parents }: LayoutContext,
): void {
  if (unique.columns.some((column) => layout.distinct.has(column))) return;
  const linked = new Set(layout.links.flatMap((link) => link.columns));
  const free = table.columns
    .filter((column) => unique.columns.includes(column.name) && !linked.has(column.name) && !column.generated)
    .filter((column) => column.labels === null && DISTINCT_TYPES.includes(column.base))
    .sort((a, b) => DISTINCT_TYPES.indexOf(a.base) - DISTINCT_TYPES.indexOf(b.base))[0];
  if (free !== undefined) {
    layout.distinct.add(free.name);
    return;
  }

  const inside = layout.links.filter((link) => link.columns.some((column) => unique.columns.includes(column)));
  if (inside.some((link) => link.mode === "pair" || link.mode === "one" || link.mode === "empty")) return;
  const later = inside.find((link) => link.mode === "later" || (link.mode === "self" && !link.required));
  if (later !== undefined) {
    later.mode = "empty"; // Null never repeats another null in a unique key.
    return;
  }
  const partner = inside.find((link) => link.mode === "owner");
  const newPartners = partner === undefined ? 0 : parents.get(partner.key.parent)!.newRows;
  if (inside.some((link) => link.mode === "lead")) {
    if (partner === undefined) {
      layout.cap = 1;
    } else {
      partner.mode = "pair";
      layout.cap = Math.min(layout.cap, newPartners);
    }
  } else if (partner !== undefined) {
    partner.mode = "one";
    layout.rowCap = Math.min(layout.rowCap, newPartners);
  } else {
    throw new Error(`no column of its unique key ${unique.name} can take new values`);
  }
}
