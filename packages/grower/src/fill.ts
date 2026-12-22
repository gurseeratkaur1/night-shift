import { planLayout, type Layout, type ParentState } from "./layout.ts";
import type { GrowthPlan, TablePlan } from "./plan.ts";
import { saltFrom } from "./random.ts";
import { checkGenerators, fillOrder } from "./rules.ts";
import type { ForeignKey, Schema, Table } from "./schema.ts";
import { childCounts, missingCounts, placeCounts, shapeOf, type Shape, type Variant } from "./shape.ts";
import { columnValues, donorPick, keyColumns, madeUp, missingExample, type ValueContext } from "./values.ts";
import { quoteIdent, type Client, type ShapeProfile, type World } from "./workspace.ts";

/** Rows of each growing table at size 1. */
export const BASE_ROWS = 5000;
const CUSTOMERS = 100;
const WIDE_CUSTOMERS = 1000;
/** Rows for a table that is empty, does not grow, and is needed by one that does. */
const LOOKUP_ROWS = 10;
const TRIAL_ROWS = 100;
const DAYS = 730;
/** Used when no row of the app's tests has a date. */
const DEFAULT_END = "2026-12-01T00:00:00Z";
/** Parent and place in one number. No parent has more children than this. */
const PLACES = 4_194_304;
/** Rows that share one time in the ties world. Common limits, such as 10, 50 or 2000, are no multiple of these. */
const TIE_GROUPS = [7, 11, 13];

export interface FillSpec {
  world: World;
  size: number;
  special: Variant | null;
  seed: number;
  /** The largest LIMIT in the app's requests. The ties world needs more rows than this for one customer. */
  maxLimit: number;
  /** The key of the test customer. The default is the customer with the most rows from the app's tests. */
  testCustomer?: string | undefined;
  profile?: ShapeProfile | undefined;
}

/** A link whose shape the world decided, and what it should look like now. */
export interface ShapedLink {
  table: string;
  columns: string[];
  parent: string;
  target: Shape;
  /** The test customer's key, when the parent is the root table. */
  testKey: string[] | null;
}

export interface FillResult {
  /** Why each table that should have grown did not. */
  notGrown: Map<string, string>;
  links: ShapedLink[];
  assumptions: string[];
  testCustomer: string[] | null;
}

/** Asks for other generators after Postgres refused the first rows of a table. */
export type Repair = (table: Table, error: string) => Promise<TablePlan["generators"] | undefined>;

interface Period { start: string; end: string }

/** Adds the rows of one world around those that the app's tests created. */
export async function fillWorld(
  client: Client, schema: Schema, plan: GrowthPlan, spec: FillSpec, repair: Repair = () => Promise.resolve(undefined),
): Promise<FillResult> {
  await client.query(`
    SET TIME ZONE 'UTC'; SET work_mem = '64MB';
    CREATE SCHEMA gp_work;
    CREATE FUNCTION gp_work.rnd(n bigint, salt bigint) RETURNS float8 LANGUAGE sql IMMUTABLE PARALLEL SAFE
      RETURN (hashint8extended(n, salt) & 4503599627370495)::float8 / 4503599627370496`);
  const filler = new Filler(client, schema, plan, spec, await findPeriod(client, schema, plan), repair);
  return filler.run();
}

async function findPeriod(client: Client, schema: Schema, plan: GrowthPlan): Promise<Period> {
  const dated = plan.tables.filter((table) => table.createdColumn !== null).map((table) => {
    const column = quoteIdent(table.createdColumn!);
    return `SELECT max(${column}::timestamptz) AS at FROM ${schema.get(table.table)!.sql} WHERE isfinite(${column})`;
  });
  const { rows } = await client.query<{ at: string }>(
    `SELECT coalesce(max(at), $1::timestamptz)::text AS at FROM (${dated.join(" UNION ALL ") || "SELECT NULL::timestamptz AS at"}) x`,
    [DEFAULT_END],
  );
  const end = `'${rows[0]!.at}'::timestamptz`;
  return { start: `(${end} - interval '${DAYS} days')`, end };
}

class Filler {
  readonly #client: Client;
  readonly #schema: Schema;
  readonly #plans: Map<string, TablePlan>;
  readonly #root: string | null;
  readonly #spec: FillSpec;
  readonly #period: Period;
  readonly #repair: Repair;
  readonly #ids: Map<string, number>;
  readonly #states = new Map<string, ParentState>();
  readonly #growing: Set<string>;
  readonly #notGrown = new Map<string, string>();
  readonly #links: ShapedLink[] = [];
  readonly #assumptions: string[] = [];
  /** Tables that the app's tests left empty. */
  readonly #invented: string[] = [];
  /** The number of the test customer among the rows of the root table. */
  #test = 1;
  #testKey: string[] | null = null;

  constructor(client: Client, schema: Schema, plan: GrowthPlan, spec: FillSpec, period: Period, repair: Repair) {
    this.#client = client;
    this.#schema = schema;
    this.#plans = new Map(plan.tables.map((table) => [table.table, table]));
    this.#root = plan.root;
    this.#spec = spec;
    this.#period = period;
    this.#repair = repair;
    this.#ids = new Map([...schema.keys()].map((name, index) => [name, index]));
    this.#growing = new Set(plan.tables.filter((table) => table.growth.startsWith("customers")).map((table) => table.table));
  }

  async run(): Promise<FillResult> {
    const { order, deferred, blocked } = fillOrder(this.#schema);
    const lookups = this.#neededLookups(order);
    if (this.#root !== null) this.#test = await this.#findTestCustomer(this.#schema.get(this.#root)!);

    for (const name of order) {
      const table = this.#schema.get(name)!;
      const unchanged: ParentState = { rows: table.rows, newRows: 0, grew: false };
      this.#states.set(name, unchanged);
      if (this.#plans.get(name)!.growth === "not_grown") this.#notGrown.set(name, this.#plans.get(name)!.why);
      if (!this.#growing.has(name) && !lookups.has(name)) continue;
      const why = blocked.get(name) ?? await this.#tryToGrow(table, deferred);
      if (why !== undefined) this.#notGrown.set(name, why);
      else if (table.rows === 0) this.#invented.push(name);
      // Its children treat a filled lookup table like one that the app's tests had filled.
      if (lookups.has(name)) this.#states.set(name, { ...this.#states.get(name)!, newRows: 0, grew: false });
    }
    await this.#closeCircles(deferred);
    this.#describe();
    return {
      notGrown: this.#notGrown, links: this.#links, assumptions: this.#assumptions, testCustomer: this.#testKey,
    };
  }

  /** Empty tables that do not grow, but that growing tables point at. */
  #neededLookups(order: string[]): Set<string> {
    const needed = new Set<string>();
    for (const name of [...order].reverse()) {
      if (!this.#growing.has(name) && !needed.has(name)) continue;
      for (const { parent } of this.#schema.get(name)!.foreignKeys) {
        const { rows } = this.#schema.get(parent)!;
        if (rows === 0 && this.#plans.get(parent)!.growth === "fixed") needed.add(parent);
      }
    }
    return needed;
  }

  async #findTestCustomer(root: Table): Promise<number> {
    if (root.rows === 0) {
      if (this.#spec.testCustomer !== undefined) throw new Error(`${root.name} is empty, so it has no row ${this.#spec.testCustomer}`);
      return 1;
    }
    const numbered = `SELECT row_number() OVER (ORDER BY ${rowOrder(root)}) AS n, t.* FROM ${root.sql} t`;
    if (this.#spec.testCustomer !== undefined) {
      const key = root.primaryKey[0];
      const { rows } = key === undefined ? { rows: [] } : await this.#client.query<{ n: number }>(
        `SELECT n::int FROM (${numbered}) p WHERE ${quoteIdent(key)}::text = $1`, [this.#spec.testCustomer]);
      if (rows[0] === undefined) throw new Error(`${root.name} has no row ${this.#spec.testCustomer}`);
      return rows[0].n;
    }
    const counts = [...this.#schema.values()].flatMap((child) =>
      child.foreignKeys.filter((key) => key.parent === root.name && child.name !== root.name).map((key) =>
        `SELECT p.n FROM ${child.sql} c JOIN (${numbered}) p ON ${sameKey(key, "c", "p")}`));
    if (counts.length === 0) return 1;
    const { rows } = await this.#client.query<{ n: number }>(
      `SELECT n::int FROM (${counts.join(" UNION ALL ")}) x GROUP BY n ORDER BY count(*) DESC, n LIMIT 1`);
    return rows[0]?.n ?? 1;
  }

  /** Returns why the table did not grow, or undefined when it did. */
  async #tryToGrow(table: Table, deferred: ReadonlySet<ForeignKey>): Promise<string | undefined> {
    const plan = this.#plans.get(table.name)!;
    const attempt = async (generators: TablePlan["generators"]): Promise<string | undefined> => {
      const assumed = this.#assumptions.length;
      await this.#client.query("BEGIN");
      try {
        const layout = planLayout(table, {
          root: this.#root, parents: this.#states, deferred, growing: this.#growing,
        });
        const link = await this.#grow(table, { ...plan, generators }, layout);
        await this.#client.query("COMMIT");
        if (link !== undefined) this.#links.push(link);
        return undefined;
      } catch (error) {
        await this.#client.query("ROLLBACK");
        this.#assumptions.length = assumed; // What was assumed for these rows went with them.
        this.#states.set(table.name, { rows: table.rows, newRows: 0, grew: false });
        return error instanceof Error ? error.message : String(error);
      }
    };
    const why = await attempt(plan.generators);
    if (why === undefined) return undefined;
    const generators = await this.#repair(table, why).catch(() => undefined);
    if (generators === undefined) return why;
    try {
      checkGenerators(table, generators);
    } catch {
      return why;
    }
    return attempt({ ...plan.generators, ...generators });
  }

  async #grow(table: Table, plan: TablePlan, layout: Layout): Promise<ShapedLink | undefined> {
    const id = this.#ids.get(table.name)!;
    const missing = table.rows === 0 ? missingExample(table, layout.links, this.#period.start) : undefined;
    if (missing !== undefined) throw new Error(missing);

    const lead = layout.links[0]?.mode === "lead" ? layout.links[0] : undefined;
    const keys = keyColumns(this.#schema, table);
    await this.#numberExistingRows(table, lead?.key, keys);
    const donors = await this.#createDonors(table, layout);

    let newRows: number;
    let shaped: ShapedLink | undefined;
    if (lead === undefined) {
      newRows = Math.max(0, Math.min(this.#rowsWithoutLead(table), layout.rowCap + table.rows) - table.rows);
      await this.#createRows(table, `
        SELECT NULL::int AS parent, g::int AS i, 0 AS owner,
               ${this.#spread(`(g - gp_work.rnd(g, ${this.#salt(table, "at")})) / ${Math.max(newRows, 1)}`, "g")} AS at
        FROM generate_series(1, ${newRows}) g`, []);
    } else {
      ({ newRows, shaped } = await this.#createChildren(table, plan, layout, lead.key, !lead.required));
    }
    this.#states.set(table.name, { rows: table.rows + newRows, newRows, grew: true });
    await this.#pickParents(table, layout);
    if (newRows > 0) await this.#insert(table, plan, layout, donors, keys);
    // Rows that point at the test customer are recognised by its key, which exists only now.
    if (table.name === this.#root) this.#testKey = await this.#keyOf(id, keys, this.#test);
    if (shaped !== undefined && shaped.parent === this.#root) {
      const names = lead!.key.parentColumns;
      shaped.testKey = await this.#keyOf(this.#ids.get(this.#root)!, names, this.#test);
    }
    return shaped;
  }

  #salt(table: Table, ...parts: string[]): string {
    return saltFrom(this.#spec.seed, table.name, ...parts);
  }

  /** A time in the period. In the ties world, groups of neighbours share one. */
  #spread(share: string, place: string): string {
    const { start, end } = this.#period;
    if (this.#spec.special === "ties") return `${end} - ((${place} - 1) / ${TIE_GROUPS[0]} + 1) * interval '1 hour'`;
    return `${start} + (${end} - ${start}) * (${share})`;
  }

  #rowsWithoutLead(table: Table): number {
    const { size, world } = this.#spec;
    if (table.name === this.#root) return (world === "wide" ? WIDE_CUSTOMERS : CUSTOMERS) * size;
    return this.#growing.has(table.name) ? BASE_ROWS * size : LOOKUP_ROWS;
  }

  /** Every row gets a number: first the existing rows, then the new ones. */
  async #numberExistingRows(table: Table, lead: ForeignKey | undefined, keys: string[]): Promise<void> {
    const id = this.#ids.get(table.name)!;
    const owner = table.name === this.#root ? "x.n" : lead === undefined ? "0" : "coalesce(p.owner, 0)";
    const parent = lead === undefined ? "" : `LEFT JOIN gp_work.w_${this.#ids.get(lead.parent)!} p ON ${this.#toParent(lead, "x", "p")}`;
    await this.#client.query(`
      CREATE UNLOGGED TABLE gp_work.w_${id} AS
      SELECT x.n, ${this.#period.start} AS at, ${owner} AS owner,
             row_number() OVER (PARTITION BY ${owner} ORDER BY x.n)::int AS k
             ${keys.map((key) => `, x.${quoteIdent(key)} AS ${workKey(key)}`).join("")}
      FROM (SELECT row_number() OVER (ORDER BY ${rowOrder(table)})::int AS n, t.* FROM ${table.sql} t) x ${parent}`);
  }

  #toParent(key: ForeignKey, child: string, parent: string): string {
    return key.columns.map((column, index) =>
      `${child}.${quoteIdent(column)} = ${parent}.${workKey(key.parentColumns[index]!)}`).join(" AND ");
  }

  /** The rows of the app's tests, to copy from. An empty table gets examples made up by type. */
  async #createDonors(table: Table, layout: Layout): Promise<{ count: number; different: Map<string, number> }> {
    const id = this.#ids.get(table.name)!;
    const columns = table.columns.filter((column) => !column.generated);
    if (table.rows > 0) {
      await this.#client.query(`
        CREATE UNLOGGED TABLE gp_work.d_${id} AS
        SELECT row_number() OVER (ORDER BY ${rowOrder(table)})::int AS gp_d, t.* FROM ${table.sql} t
        ORDER BY gp_d LIMIT 1000`);
    } else {
      const examples = columns.map((column) => {
        const link = layout.links.find((each) => each.mode === "fixed" && each.columns.includes(column.name));
        let value = madeUp(column, this.#period.start) ?? "NULL";
        if (link !== undefined) {
          const parent = this.#schema.get(link.key.parent)!;
          const source = quoteIdent(link.key.parentColumns[link.key.columns.indexOf(column.name)]!);
          const { rows } = this.#states.get(parent.name)!;
          value = `(SELECT t.${source} FROM ${parent.sql} t ORDER BY ${rowOrder(parent)} OFFSET (g - 1) % ${rows} LIMIT 1)`;
        }
        return `(${value})::${column.type} AS ${quoteIdent(column.name)}`;
      });
      await this.#client.query(`
        CREATE UNLOGGED TABLE gp_work.d_${id} AS SELECT g AS gp_d, ${examples.join(", ")} FROM generate_series(1, 20) g`);
    }
    const { rows } = await this.#client.query<{ count: number; different: number[] }>(`
      SELECT count(*)::int AS count,
             ARRAY[${columns.map((column) => `count(DISTINCT d.${quoteIdent(column.name)}::text)::int`).join(", ")}] AS different
      FROM gp_work.d_${id} d`);
    const { count, different } = rows[0]!;
    return { count, different: new Map(columns.map((column, index) => [column.name, different[index]!])) };
  }

  /** Gives each parent of the lead link its children, as the world's shape says. */
  async #createChildren(
    table: Table, plan: TablePlan, layout: Layout, lead: ForeignKey, optional: boolean,
  ): Promise<{ newRows: number; shaped: ShapedLink }> {
    const { world, size, special, seed, maxLimit, profile } = this.#spec;
    const id = this.#ids.get(table.name)!;
    const parentId = this.#ids.get(lead.parent)!;
    const parents = this.#states.get(lead.parent)!.rows;
    const atRoot = lead.parent === this.#root;

    const { rows: existing } = await this.#client.query<{ n: number; count: number }>(`
      SELECT p.n, count(*)::int AS count FROM ${table.sql} c
      JOIN gp_work.w_${parentId} p ON ${this.#toParent(lead, "c", "p")} GROUP BY p.n`);
    const have = new Map(existing.map((row) => [row.n, row.count]));
    const linked = existing.reduce((sum, row) => sum + row.count, 0);

    let wanted = BASE_ROWS * size;
    // Two children for each parent, so that the counts can differ without leaving one empty.
    if (world === "awkward" && !atRoot) wanted *= 2;
    if (special === "ties" && atRoot) wanted = Math.max(wanted, 2 * maxLimit);
    const unlinked = this.#unlinkedRows(table, optional, wanted, linked);
    const request = {
      world, special, parents, atRoot, cap: layout.cap, maxLimit,
      children: Math.max(linked, Math.min(wanted - unlinked, layout.rowCap + linked)),
      profile: profile?.foreignKeys.find((shape) =>
        shape.table === table.name && shape.parentTable === lead.parent && shape.columns.join() === lead.columns.join()),
    };
    const counts = childCounts(request);
    const link = `${table.name}.${lead.columns.join()}`;
    const placed = placeCounts(counts, {
      world, special, seed, link, test: atRoot ? this.#test : null,
      existing: Math.min(parents, this.#schema.get(lead.parent)!.rows),
    });
    const children = counts.reduce((sum, count) => sum + count, 0);
    if (Number.isFinite(layout.cap) && children < request.children) {
      this.#assumptions.push(`${table.name} has ${children} rows, because a unique key limits it to ${layout.cap} per ${lead.parent} row.`);
    }
    if (world === "profile" && request.profile === undefined) {
      this.#assumptions.push(`The shape profile does not cover ${link}, so its children are spread evenly enough to have no giant.`);
    }
    const missing = missingCounts(placed, have, children - linked);
    const added = missing.reduce((sum, count) => sum + count, 0);
    const blanks = Math.max(0, unlinked - (table.rows - linked));

    const { start, end } = this.#period;
    const crossing = special === "ties" && atRoot && plan.createdColumn !== null;
    for (const group of crossing ? TIE_GROUPS : TIE_GROUPS.slice(0, 1)) {
      const at = special === "ties"
        ? `${end} - ((i - 1) / ${group} + 1) * ((${end} - ${start}) / ${Math.ceil((counts[0] ?? 0) / group) + 1})`
        : `p.at + (${end} - p.at) * gp_work.rnd(p.n::bigint * ${PLACES} + i, ${this.#salt(table, "at")})`;
      await this.#createRows(table, `
        SELECT p.n AS parent, i, p.owner, ${at} AS at
        FROM (SELECT u.missing, u.n::int AS n FROM unnest($1::int[]) WITH ORDINALITY AS u (missing, n) WHERE u.missing > 0) c
        JOIN gp_work.w_${parentId} p ON p.n = c.n CROSS JOIN LATERAL generate_series(1, c.missing) i
        UNION ALL
        SELECT NULL, g, 0, ${this.#spread(`gp_work.rnd(g, ${this.#salt(table, "blank")})`, "g")}
        FROM generate_series(1, ${blanks}) g`, [`{${missing.join(",")}}`]);
      if (!crossing || await this.#tieCrossesLimit(table, plan.createdColumn!, lead)) break;
      if (group === TIE_GROUPS.at(-1)) throw new Error(`no tie crosses the limit of ${maxLimit} rows`);
      await this.#client.query(`DROP TABLE gp_work.r_${id}`);
    }

    const final = missing.map((count, index) => count + (have.get(index + 1) ?? 0));
    return {
      newRows: added + blanks,
      shaped: {
        table: table.name, columns: lead.columns, parent: lead.parent, testKey: null,
        target: shapeOf(final, atRoot ? this.#test : null),
      },
    };
  }

  /** Rows whose lead link is empty. */
  #unlinkedRows(table: Table, optional: boolean, wanted: number, linked: number): number {
    if (!optional) return 0;
    const existing = table.rows - linked;
    if (this.#spec.special === "blanks") return Math.round(wanted / 2);
    if (this.#spec.world === "awkward" || table.rows === 0) return existing;
    return Math.max(existing, Math.round(wanted * Math.min(0.5, existing / table.rows)));
  }

  /** `source` gives parent, i, owner and at. Rows are numbered in the order of their time, with parents mixed. */
  async #createRows(table: Table, source: string, values: unknown[]): Promise<void> {
    const id = this.#ids.get(table.name)!;
    const { special } = this.#spec;
    const place = special === "duplicates" ? "((i + 1) / 2)" : "i";
    let depends = "n::bigint";
    if (special === "ties") depends = "(i - 1)::bigint";
    if (special === "duplicates") depends = `coalesce(parent, 0)::bigint * ${PLACES} + ${place}`;
    await this.#client.query(`
      CREATE UNLOGGED TABLE gp_work.r_${id} (n int, parent int, i int, at timestamptz, owner int, k int, pick int, g bigint)`);
    await this.#client.query(`
      INSERT INTO gp_work.r_${id}
      SELECT n, parent, i, at, owner, k, ${special === "ties" || special === "duplicates" ? place : "k"}, ${depends}
      FROM (
        SELECT y.*, (row_number() OVER (PARTITION BY y.owner ORDER BY y.n) + coalesce(o.rows, 0))::int AS k
        FROM (
          SELECT z.n, z.parent, z.i, z.at, ${table.name === this.#root ? "z.n" : "z.owner"} AS owner
          FROM (SELECT (row_number() OVER (ORDER BY at, parent, i) + ${table.rows})::int AS n, s.* FROM (${source}) s) z
        ) y
        LEFT JOIN (SELECT owner, count(*) AS rows FROM gp_work.w_${id} GROUP BY owner) o ON o.owner = y.owner
      ) x`, values);
    await this.#client.query(`ANALYZE gp_work.r_${id}`);
  }

  async #tieCrossesLimit(table: Table, createdColumn: string, lead: ForeignKey): Promise<boolean> {
    const { maxLimit } = this.#spec;
    const { rows } = await this.#client.query<{ rows: number; times: number }>(`
      SELECT count(*)::int AS rows, count(DISTINCT at)::int AS times FROM (
        SELECT at, row_number() OVER (ORDER BY at DESC) AS place FROM (
          SELECT at FROM gp_work.r_${this.#ids.get(table.name)!} WHERE parent = $1
          UNION ALL
          SELECT c.${quoteIdent(createdColumn)}::timestamptz FROM ${table.sql} c
          JOIN gp_work.w_${this.#ids.get(lead.parent)!} p ON ${this.#toParent(lead, "c", "p")} WHERE p.n = $1
        ) x
      ) y WHERE place IN ($2::int, $2::int + 1)`, [this.#test, maxLimit]);
    return rows[0]!.rows === 2 && rows[0]!.times === 1;
  }

  /** Chooses the parents of all links that the shape does not decide. */
  async #pickParents(table: Table, layout: Layout): Promise<void> {
    const id = this.#ids.get(table.name)!;
    for (const [index, { key, mode, required }] of layout.links.entries()) {
      if (mode !== "owner" && mode !== "pair" && mode !== "one") continue;
      const parentId = this.#ids.get(key.parent)!;
      const { rows, newRows } = this.#states.get(key.parent)!;
      const salt = this.#salt(table, "pick", key.name);
      const first = rows - newRows + 1;
      const chosen = {
        owner: `coalesce(p.n, ${required ? `1 + floor(gp_work.rnd(r.g, ${salt}) * ${rows})::int` : "NULL"})`,
        pair: `${first} + (floor(gp_work.rnd(r.parent, ${salt}) * ${newRows})::int + r.i - 1) % ${newRows}`,
        one: `${first} + (r.n - ${table.rows} - 1) % ${newRows}`,
      }[mode];
      const owned = mode !== "owner" ? "" : `
        LEFT JOIN (SELECT owner, count(*)::int AS rows FROM gp_work.w_${parentId} GROUP BY owner) o ON o.owner = r.owner
        LEFT JOIN gp_work.w_${parentId} p ON p.owner = r.owner AND p.k = 1 + (r.pick - 1) % o.rows`;
      await this.#client.query(`
        CREATE UNLOGGED TABLE gp_work.s_${id}_${index} AS SELECT r.n, ${chosen} AS p FROM gp_work.r_${id} r ${owned}`);
      await this.#client.query(`ANALYZE gp_work.s_${id}_${index}`);
    }
  }

  async #insert(
    table: Table, plan: TablePlan, layout: Layout, donors: { count: number; different: Map<string, number> }, keys: string[],
  ): Promise<void> {
    const id = this.#ids.get(table.name)!;
    const maxima = new Map<string, string>();
    for (const name of layout.distinct) {
      const column = quoteIdent(name);
      if (!["int2", "int4", "int8", "numeric"].includes(table.columns.find((each) => each.name === name)!.base)) continue;
      const { rows } = await this.#client.query<{ max: string }>(
        `SELECT greatest(0, ceil(coalesce(max(${column}), 0)))::text AS max FROM ${table.sql}`);
      maxima.set(name, rows[0]!.max);
    }
    /** One statement's parameters and the parts of its text. */
    const compose = (): { values: string[]; columns: Map<string, string>; from: (self: boolean) => string } => {
      const values: string[] = [];
      const context: ValueContext = {
        table, plan, layout, maxima, donorCount: donors.count, different: donors.different,
        donors: `gp_work.d_${id}`, realDonors: table.rows > 0, start: this.#period.start, existing: table.rows,
        world: this.#spec.world, special: this.#spec.special, seed: this.#spec.seed,
        bind: (value) => `$${values.push(value)}::text`,
      };
      const from = (self: boolean): string => `
        FROM gp_work.r_${id} r
        JOIN gp_work.d_${id} d ON d.gp_d = ${donorPick(context, "d")}
        JOIN gp_work.d_${id} d2 ON d2.gp_d = ${donorPick(context, "d2")}
        ${layout.links.map((link, index) => this.#joinParent(table, link.key, link.mode, index, link.required, self)).join("\n")}`;
      return { values, columns: columnValues(context), from };
    };

    const own = compose();
    await this.#client.query(`
      INSERT INTO gp_work.w_${id} (n, at, owner, k ${keys.map((key) => `, ${workKey(key)}`).join("")})
      SELECT r.n, r.at, r.owner, r.k ${keys.map((key) => `, ${own.columns.get(key) ?? "NULL"}`).join("")} ${own.from(false)}
      ${unusedParameters(own.values)}`, own.values);
    await this.#client.query(`ANALYZE gp_work.w_${id}`);

    const { values, columns, from } = compose();
    const insert = (limit: string): string => `
      INSERT INTO ${table.sql} (${[...columns.keys()].map(quoteIdent).join(", ")}) OVERRIDING SYSTEM VALUE
      SELECT ${[...columns.values()].join(", ")} ${from(true)} ${limit} ORDER BY r.n`;
    // The first rows go in with every check on. Then the foreign keys rest, and are checked together at the end.
    await this.#client.query("SAVEPOINT trial");
    await this.#client.query(insert(`WHERE r.n <= ${table.rows + TRIAL_ROWS}`), values);
    await this.#client.query("SET CONSTRAINTS ALL IMMEDIATE");
    await this.#client.query("ROLLBACK TO SAVEPOINT trial");
    if (table.triggers.length === 0) await this.#client.query("SET LOCAL session_replication_role = replica");
    await this.#client.query(insert(""), values);
  }

  #joinParent(table: Table, key: ForeignKey, mode: string, index: number, required: boolean, self: boolean): string {
    const parent = `gp_work.w_${this.#ids.get(key.parent)!} l${index}`;
    switch (mode) {
      case "lead": return `LEFT JOIN ${parent} ON l${index}.n = r.parent`;
      case "owner": case "pair": case "one": {
        const picked = `gp_work.s_${this.#ids.get(table.name)!}_${index}`;
        return `LEFT JOIN ${picked} s${index} ON s${index}.n = r.n LEFT JOIN ${parent} ON l${index}.n = s${index}.p`;
      }
      case "self": {
        // The first row of a customer has no earlier one. If it must have a parent, it is its own.
        const earlier = `greatest(1, ceil(gp_work.rnd(r.g, ${this.#salt(table, "self", key.name)}) * (r.k - 1)))::int`;
        const first = required ? "" : " AND r.k > 1";
        return self
          ? `LEFT JOIN ${parent} ON l${index}.owner = r.owner AND l${index}.k = ${earlier}${first}`
          : `LEFT JOIN ${parent} ON false`;
      }
      default: return "";
    }
  }

  async #keyOf(id: number, columns: string[], n: number): Promise<string[]> {
    const { rows } = await this.#client.query<{ key: string[] }>(
      `SELECT ARRAY[${columns.map((column) => `${workKey(column)}::text`).join(", ")}]::text[] AS key FROM gp_work.w_${id} WHERE n = $1`, [n]);
    return rows[0]!.key;
  }

  /** Fills the links that were left empty because they close a circle. */
  async #closeCircles(deferred: ReadonlySet<ForeignKey>): Promise<void> {
    for (const table of this.#schema.values()) {
      for (const key of table.foreignKeys.filter((each) => deferred.has(each))) {
        const linked = new Set(table.foreignKeys.filter((each) => each !== key).flatMap((each) => each.columns));
        const inUnique = table.uniques.some((unique) => unique.columns.some((column) => key.columns.includes(column)));
        const grew = this.#states.get(table.name)!.grew && this.#states.get(key.parent)!.grew;
        if (!grew || inUnique || table.primaryKey.length === 0 || key.columns.some((column) => linked.has(column))) {
          if (this.#states.get(table.name)!.newRows > 0) {
            this.#assumptions.push(`${table.name}.${key.columns.join()} is empty in every new row, because it closes a circle of links.`);
          }
          continue;
        }
        const id = this.#ids.get(table.name)!;
        const parentId = this.#ids.get(key.parent)!;
        const sets = key.columns.map((column, index) => `${quoteIdent(column)} = p.${workKey(key.parentColumns[index]!)}`);
        const same = table.primaryKey.map((column) => `t.${quoteIdent(column)} = w.${workKey(column)}`);
        await this.#client.query("BEGIN");
        try {
          await this.#client.query(`
            UPDATE ${table.sql} t SET ${sets.join(", ")}
            FROM gp_work.w_${id} w
            JOIN (SELECT owner, count(*)::int AS rows FROM gp_work.w_${parentId} GROUP BY owner) o ON o.owner = w.owner
            JOIN gp_work.w_${parentId} p ON p.owner = w.owner AND p.k = 1 + (w.k - 1) % o.rows
            WHERE w.n > ${table.rows} AND ${same.join(" AND ")}`);
          await this.#client.query("COMMIT");
        } catch (error) {
          await this.#client.query("ROLLBACK");
          this.#assumptions.push(`${table.name}.${key.columns.join()} is empty in every new row: ${(error as Error).message}.`);
        }
      }
    }
  }

  #describe(): void {
    const { world, special } = this.#spec;
    const inferred = [...this.#schema.values()].flatMap((table) => table.foreignKeys)
      .filter((key) => key.inferred).map((key) => key.name);
    if (inferred.length > 0) {
      this.#assumptions.push(`These columns were taken as links because of their names: ${inferred.join(", ")}.`);
    }
    if (this.#invented.length > 0) {
      this.#assumptions.push(`The app's tests left no rows in ${this.#invented.join(", ")}, so their values are made up by type.`);
    }
    this.#assumptions.push(
      `Rows were made over ${DAYS} days. How many blanks there are, and how long values are, follows the app's tests.`,
    );
    const shapes: Record<string, string> = {
      whale: "The test customer owns 20% of the rows.",
      popular_few: "A few customers own most rows, and the test customer is the second largest. Links below customers have a softer peak.",
      wide: "There are ten times as many customers as in the other worlds, each with few rows.",
      even: "Every customer has the same number of rows, which real data never has.",
      awkward: `The data is uneven, and ${special === null ? "none of the special cases is active" : `the special case ${special} is active`}.`,
      profile: "Children per parent follow the shape profile. The test customer is the largest one.",
    };
    this.#assumptions.push(shapes[world]!);
  }
}

/** Postgres refuses parameters that a statement does not mention. */
function unusedParameters(values: string[]): string {
  return values.length === 0 ? "" : `WHERE num_nulls(${values.map((_, index) => `$${index + 1}::text`).join(", ")}) = 0`;
}

const workKey = (column: string): string => quoteIdent(`k:${column}`);

function sameKey(key: ForeignKey, child: string, parent: string): string {
  return key.columns.map((column, index) =>
    `${child}.${quoteIdent(column)} = ${parent}.${quoteIdent(key.parentColumns[index]!)}`).join(" AND ");
}

/** An order that does not depend on where a row is stored. */
function rowOrder(table: Table): string {
  return table.primaryKey.length > 0
    ? table.primaryKey.map((column) => `t.${quoteIdent(column)}`).join(", ")
    : "t::text";
}
