import { z } from "zod";

/** A program and its arguments. It never goes through a shell. */
const Command = z.tuple([z.string().min(1)], z.string());

const VariableName = z.string().regex(/^[A-Za-z_]\w*$/, "must be the name of an environment variable");

/** `gp.target.json`: how to install, migrate, start and test the target app. */
export const TargetConfig = z.strictObject({
  install: Command,
  migrate: Command,
  start: Command,
  test: Command,
  /** The names of the variables through which the app and its tests receive these values. */
  env: z.strictObject({ databaseUrl: VariableName, port: VariableName, baseUrl: VariableName }),
  healthPath: z.string().startsWith("/"),
});
export type TargetConfig = z.infer<typeof TargetConfig>;
