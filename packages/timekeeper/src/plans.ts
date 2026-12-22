/** How many different statements are kept with their plan. The totals always cover every statement. */
const STATEMENTS_KEPT = 50;

export interface Statement {
  text: string;
  times: number;
  rowsHandled: number;
  /** The plan of the run that handled the most rows. */
  plan: unknown;
  mostRows: number;
}

export interface Counts {
  rowsHandled: number;
  queries: number;
  pagesTouched: number;
  tempFiles: number;
}

/** Adds up the plans of one request. */
export class PlanTotals {
  #rows = 0;
  #queries = 0;
  #pages = 0;
  #temp = 0;
  readonly #statements = new Map<string, Statement>();

  add(explain: Record<string, unknown>): void {
    const text = String(explain["Query Text"]);
    const plan = explain["Plan"];
    const rows = rowsHandled(plan);
    this.#queries += 1;
    this.#rows += rows;
    // Postgres counts the blocks of the nodes below a node in that node too, so the top one has them all.
    this.#pages += field(plan, "Shared Hit Blocks") + field(plan, "Shared Read Blocks");
    this.#temp += field(plan, "Temp Written Blocks");

    const known = this.#statements.get(text);
    if (known === undefined) {
      if (this.#statements.size < STATEMENTS_KEPT) {
        this.#statements.set(text, { text, times: 1, rowsHandled: rows, plan, mostRows: rows });
      }
      return;
    }
    known.times += 1;
    known.rowsHandled += rows;
    if (rows > known.mostRows) {
      known.mostRows = rows;
      known.plan = plan;
    }
  }

  /** Postgres can report parts of a row, as averages over loops. Only the total is rounded. */
  get counts(): Counts {
    return { rowsHandled: Math.round(this.#rows), queries: this.#queries, pagesTouched: this.#pages, tempFiles: this.#temp };
  }

  /** The statements that handled the most rows come first. */
  get statements(): Statement[] {
    return [...this.#statements.values()].sort((a, b) => b.rowsHandled - a.rowsHandled);
  }
}

/** Every row that any node of the plan produced or threw away, over all of its loops. */
export function rowsHandled(plan: unknown): number {
  const rows = field(plan, "Actual Rows") + field(plan, "Rows Removed by Filter") +
    field(plan, "Rows Removed by Join Filter") + field(plan, "Rows Removed by Index Recheck");
  const children = (plan as { Plans?: unknown[] } | undefined)?.Plans ?? [];
  return children.reduce<number>((sum, child) => sum + rowsHandled(child), rows * field(plan, "Actual Loops"));
}

function field(plan: unknown, name: string): number {
  const value = Number((plan as Record<string, unknown> | undefined)?.[name] ?? 0);
  if (!Number.isFinite(value)) throw new Error(`The plan has no number for ${name}`);
  return value;
}
