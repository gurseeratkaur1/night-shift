import { pool } from "./db.js";
import { created, ok } from "./http.js";

export async function createProduct({ body }) {
  const { rows } = await pool.query(
    `INSERT INTO products (sku, name, price_cents) VALUES ($1, $2, $3)
     RETURNING id, sku, name, price_cents AS "priceCents"`,
    [body.sku, body.name, body.priceCents],
  );
  return created(rows[0]);
}

/** The ten products with the most units sold. */
export async function busiest() {
  const products = await pool.query("SELECT id, sku, name FROM products");
  const items = await pool.query("SELECT product_id, quantity FROM order_items");
  const units = new Map(products.rows.map((product) => [product.id, 0]));
  for (const item of items.rows) {
    units.set(item.product_id, units.get(item.product_id) + item.quantity);
  }
  const ranked = products.rows
    .map((product) => ({ ...product, units: units.get(product.id) }))
    .sort((a, b) => b.units - a.units || a.id - b.id);
  return ok(ranked.slice(0, 10));
}
