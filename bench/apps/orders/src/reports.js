import { pool } from "./db.js";
import { idFrom, ok } from "./http.js";

const EXPORT_LIMIT = 2000;

/** The ten customers who paid the most. */
export async function topCustomers() {
  const customers = await pool.query(
    `SELECT c.id, c.name, n.name AS country
     FROM customers c
     LEFT JOIN countries n ON n.code = c.country_code`,
  );
  const report = [];
  for (const customer of customers.rows) {
    const paid = await pool.query(
      `SELECT coalesce(sum(total_cents), 0)::bigint AS total
       FROM orders WHERE customer_id = $1 AND status = 'paid'`,
      [customer.id],
    );
    report.push({ ...customer, totalCents: paid.rows[0].total });
  }
  report.sort((a, b) => b.totalCents - a.totalCents || a.id - b.id);
  return ok(report.slice(0, 10));
}

/** The newest orders of one customer, with their items, for a spreadsheet. */
export async function exportOrders({ query }) {
  const customerId = idFrom(query.get("customerId"), "customerId");
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.total_cents AS "totalCents", o.created_at AS "createdAt", u.name AS "placedBy"
     FROM orders o
     LEFT JOIN users u ON u.id = o.placed_by
     WHERE o.customer_id = $1
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT ${EXPORT_LIMIT}`,
    [customerId],
  );
  const orders = [];
  for (const order of rows) {
    const items = await pool.query(
      `SELECT p.sku, i.quantity, i.line_total_cents AS "lineTotalCents"
       FROM order_items i
       JOIN products p ON p.id = i.product_id
       WHERE i.order_id = $1
       ORDER BY i.id`,
      [order.id],
    );
    orders.push({ ...order, items: items.rows });
  }
  return ok(orders);
}
