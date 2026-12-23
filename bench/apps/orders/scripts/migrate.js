import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pool, transaction } from "../src/db.js";

const folder = path.resolve(import.meta.dirname, "../migrations");

await pool.query(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
const { rows } = await pool.query("SELECT name FROM schema_migrations");
const applied = new Set(rows.map((row) => row.name));

const files = (await readdir(folder)).filter((name) => name.endsWith(".sql")).sort();
for (const name of files) {
  if (applied.has(name)) continue;
  const sql = await readFile(path.join(folder, name), "utf8");
  await transaction(async (client) => {
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
  });
  console.log(`applied ${name}`);
}
await pool.end();
