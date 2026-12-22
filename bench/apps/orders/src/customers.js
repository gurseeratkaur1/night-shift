import { pool } from "./db.js";
import { created, idFrom, ok, one } from "./http.js";

export async function listCountries() {
  const { rows } = await pool.query("SELECT code, name FROM countries ORDER BY name");
  return ok(rows);
}

export async function createCustomer({ body }) {
  const { rows } = await pool.query(
    `INSERT INTO customers (name, email, country_code) VALUES ($1, $2, $3)
     RETURNING id, name, email, country_code AS "countryCode"`,
    [body.name, body.email, body.countryCode],
  );
  return created(rows[0]);
}

export async function createUser({ body }) {
  const { rows } = await pool.query(
    `INSERT INTO users (customer_id, name, email) VALUES ($1, $2, $3)
     RETURNING id, customer_id AS "customerId", name, email`,
    [body.customerId, body.name, body.email],
  );
  return created(rows[0]);
}

/** The latest orders, and for every status how many there are and when the last one was made. */
export async function listOrders({ params }) {
  const id = idFrom(params.id, "id");
  const customer = one(await pool.query("SELECT id, name FROM customers WHERE id = $1", [id]), "customer");
  const latest = await pool.query(
    `SELECT o.id, o.status, o.total_cents AS "totalCents", o.note, o.created_at AS "createdAt",
            u.name AS "placedBy"
     FROM orders o
     LEFT JOIN users u ON u.id = o.placed_by
     WHERE o.customer_id = $1
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT 20`,
    [id],
  );
  const statuses = await pool.query(
    `SELECT s.status,
            (SELECT count(*) FROM orders o WHERE o.customer_id = $1 AND o.status = s.status) AS orders,
            (SELECT max(o.created_at) FROM orders o WHERE o.customer_id = $1 AND o.status = s.status) AS "lastAt"
     FROM unnest(enum_range(NULL::order_status)) AS s (status)
     ORDER BY s.status`,
    [id],
  );
  return ok({ customer, statuses: statuses.rows, latest: latest.rows });
}

/** The people whose orders most often fall on the same day as other orders of this customer. */
export async function relatedUsers({ params }) {
  const id = idFrom(params.id, "id");
  const { rows } = await pool.query(
    `SELECT u.id, u.name, count(*) AS "sharedOrders"
     FROM orders mine
     JOIN orders other
       ON other.customer_id = mine.customer_id
      AND other.created_at::date = mine.created_at::date
      AND other.id <> mine.id
     JOIN users u ON u.id = other.placed_by
     WHERE mine.customer_id = $1
     GROUP BY u.id, u.name
     ORDER BY count(*) DESC, u.id
     LIMIT 10`,
    [id],
  );
  return ok(rows);
}

export async function summary({ params }) {
  const id = idFrom(params.id, "id");
  const result = await pool.query(
    `WITH paid AS (
       SELECT count(*) AS orders, coalesce(sum(total_cents), 0)::bigint AS total, max(created_at) AS last_at
       FROM orders
       WHERE customer_id = $1 AND status = 'paid'
     )
     SELECT c.id, c.name, c.email, n.name AS country,
            (SELECT count(*) FROM users u WHERE u.customer_id = c.id) AS users,
            paid.orders AS "paidOrders", paid.total AS "paidCents", paid.last_at AS "lastPaidAt"
     FROM customers c
     CROSS JOIN paid
     LEFT JOIN countries n ON n.code = c.country_code
     WHERE c.id = $1`,
    [id],
  );
  return ok(one(result, "customer"));
}
