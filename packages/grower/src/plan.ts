import { z } from "zod";

/** The only ways to fill a column that a plan may ask for. A plan never carries SQL or code. */
export const Generator = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pattern"), pattern: z.string().min(1) }), // "{n}" is the row number
  z.strictObject({ type: z.literal("range"), min: z.number(), max: z.number() })
    .refine((range) => range.min <= range.max, "min is larger than max"),
  z.strictObject({
    type: z.literal("choice"),
    values: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1),
  }),
  z.strictObject({ type: z.literal("copy"), column: z.string().min(1) }),
]);
export type Generator = z.infer<typeof Generator>;

export const TablePlan = z.strictObject({
  table: z.string().min(1),
  growth: z.enum(["customers", "customers_and_time", "fixed", "not_grown"]),
  createdColumn: z.string().nullable(),
  generators: z.record(z.string(), Generator), // by column
  why: z.string().min(1),
}).refine(
  (plan) => plan.growth !== "customers_and_time" || plan.createdColumn !== null,
  { path: ["createdColumn"], message: "a table that grows with time needs its creation date column" },
);
export type TablePlan = z.infer<typeof TablePlan>;

export const GrowthPlan = z.strictObject({
  version: z.literal(1),
  source: z.enum(["rules", "model"]),
  /** The table that most others reach through foreign keys. Its rows are the customers. */
  root: z.string().nullable(),
  tables: z.array(TablePlan),
});
export type GrowthPlan = z.infer<typeof GrowthPlan>;
