import { z } from "zod";

const count = z.int().nonnegative();
const share = z.number().min(0).max(1);

/** A smaller group could point at a single customer, so it is never exported. */
export const MIN_PARENTS = 20;

/** How many children the parents of one foreign key have. Percentiles cover parents with children. */
export const ForeignKeyShape = z.strictObject({
  table: z.string(),
  columns: z.array(z.string()).min(1),
  parentTable: z.string(),
  parentsWithChildren: count.min(MIN_PARENTS),
  p50: z.number().nonnegative(),
  p90: z.number().nonnegative(),
  p99: z.number().nonnegative(),
  largest: count,
  topShare: share, // the part of all children that belongs to the largest parent
}).refine(
  ({ p50, p90, p99, largest }) => p50 <= p90 && p90 <= p99 && p99 <= largest,
  "percentiles must not decrease",
);
export type ForeignKeyShape = z.infer<typeof ForeignKeyShape>;

/** Counts only. It never holds a value from a row. */
export const ShapeProfile = z.strictObject({
  version: z.literal(1),
  foreignKeys: z.array(ForeignKeyShape),
  blankRates: z.array(z.strictObject({ table: z.string(), column: z.string(), rate: share })),
  rowsPerMonth: z.array(z.strictObject({
    table: z.string(),
    column: z.string(),
    months: z.array(z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), rows: count })),
  })),
  /** Names were replaced with codes, or the largest value was rounded. */
  namesHidden: z.boolean(),
  largestRounded: z.boolean(),
});
export type ShapeProfile = z.infer<typeof ShapeProfile>;
