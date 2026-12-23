import { pool, transaction } from "./db.js";
import { created, HttpError, idFrom, ok, one } from "./http.js";

const ORDER_COLUMNS = `id, customer_id AS "customerId", placed_by AS "placedBy", status,
  total_cents AS "totalCents", shipping_address AS "shippingAddress", note, created_at AS "createdAt"`;

export async function createOrder({ body }) {
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, "items must not be empty");
  const productIds = items.map((item) => item.productId);
  const quantities = items.map((item) => item.quantity);

  const order = await transaction(async (client) => {
    const products = await client.query(
      "SELECT id, price_cents FROM products WHERE id = ANY ($1::bigint[])", [productIds],
    );
    const prices = new Map(products.rows.map((row) => [row.id, row.price_cents]));
    const unitPrices = productIds.map((id) => {
      if (!prices.has(id)) throw new HttpError(400, `there is no product ${id}`);
      return prices.get(id);
    });
    const total = unitPrices.reduce((sum, price, index) => sum + price * quantities[index], 0);
    const { rows } = await client.query(
      `INSERT INTO orders (customer_id, placed_by, status, total_cents, shipping_address, note, created_at)
       VALUES ($1, $2, coalesce($3::order_status, 'placed'), $4, $5, $6, coalesce($7::timestamptz, now()))
       RETURNING ${ORDER_COLUMNS}`,
      [body.customerId, body.placedBy, body.status, total, body.shippingAddress, body.note, body.createdAt],
    );
    await client.query(
      `INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents)
       SELECT $1, * FROM unnest($2::bigint[], $3::integer[], $4::integer[])`,
      [rows[0].id, productIds, quantities, unitPrices],
    );
    return rows[0];
  });
  return created(order);
}

export async function updateOrder({ params, body }) {
  const id = idFrom(params.id, "id");
  const result = await pool.query(
    `UPDATE orders SET status = coalesce($2::order_status, status), note = coalesce($3, note)
     WHERE id = $1
     RETURNING ${ORDER_COLUMNS}`,
    [id, body.status, body.note],
  );
  return ok(one(result, "order"));
}

export async function getOrder({ params }) {
  const id = idFrom(params.id, "id");
  const order = one(await pool.query(`SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`, [id]), "order");
  const items = await pool.query(
    `SELECT p.sku, p.name, i.quantity, i.line_total_cents AS "lineTotalCents"
     FROM order_items i
     JOIN products p ON p.id = i.product_id
     WHERE i.order_id = $1
     ORDER BY i.id`,
    [id],
  );
  return ok({ ...order, items: items.rows });
}

/** The 50 newest orders, for the start page. */
export async function recent() {
  const { rows } = await pool.query(
    `SELECT id, customer_id, status, total_cents AS "totalCents", created_at AS "createdAt"
     FROM orders ORDER BY id DESC LIMIT 50`,
  );
  const orders = [];
  for (const { customer_id: customerId, ...order } of rows) {
    const customer = await pool.query("SELECT name FROM customers WHERE id = $1", [customerId]);
    orders.push({ ...order, customer: customer.rows[0].name });
  }
  return ok(orders);
}
