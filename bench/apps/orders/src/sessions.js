import { pool } from "./db.js";
import { created, idFrom, ok, one } from "./http.js";

const SESSION_COLUMNS = `id, user_id AS "userId", device, created_at AS "createdAt", revoked_at AS "revokedAt"`;

export async function createSession({ body }) {
  const { rows } = await pool.query(
    `INSERT INTO sessions (user_id, device) VALUES ($1, $2) RETURNING ${SESSION_COLUMNS}`,
    [body.userId, body.device],
  );
  return created(rows[0]);
}

export async function revokeSession({ params }) {
  const result = await pool.query(
    `UPDATE sessions SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1 RETURNING ${SESSION_COLUMNS}`,
    [idFrom(params.id, "id")],
  );
  return ok(one(result, "session"));
}

/** How many sessions are open, and the 50 newest of them. */
export async function openSessions() {
  const { rows } = await pool.query(`SELECT ${SESSION_COLUMNS} FROM sessions`);
  const open = rows.filter((session) => session.revokedAt === null);
  open.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  return ok({ open: open.length, latest: open.slice(0, 50) });
}

export async function allSessions() {
  const { rows } = await pool.query(`SELECT ${SESSION_COLUMNS} FROM sessions ORDER BY id`);
  return ok(rows);
}
