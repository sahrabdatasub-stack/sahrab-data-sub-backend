const { STAFF_ROLE_RANK } = require("./staffPolicy");

async function getVisibleUserIds(pool, actor) {
  if (actor.role === "CEO") {
    const result = await pool.query("SELECT id FROM users");
    return result.rows.map((row) => row.id);
  }
  if (actor.role === "ADMIN") {
    const result = await pool.query("SELECT id FROM users WHERE role <> 'CEO'");
    return result.rows.map((row) => row.id);
  }
  if (actor.role === "STATE_MANAGER") {
    const actorResult = await pool.query(
      "SELECT operating_state FROM users WHERE id = $1",
      [actor.id]
    );
    const operatingState = actorResult.rows[0]?.operating_state;
    if (!operatingState) return [];
    const result = await pool.query(
      "SELECT id FROM users WHERE operating_state = $1 AND id <> $2",
      [operatingState, actor.id]
    );
    return result.rows.map((row) => row.id);
  }
  if (actor.role === "AGENT") {
    const result = await pool.query(
      "SELECT id FROM users WHERE recruited_by = $1 AND role = 'CUSTOMER'",
      [actor.id]
    );
    return result.rows.map((row) => row.id);
  }
  if (actor.role === "TEAM_LEADER") {
    const result = await pool.query(
      `WITH RECURSIVE downline AS (
         SELECT id FROM users WHERE recruited_by = $1
         UNION ALL
         SELECT u.id
         FROM users u
         JOIN downline d ON u.recruited_by = d.id
       )
       SELECT id FROM downline`,
      [actor.id]
    );
    return result.rows.map((row) => row.id);
  }
  return [actor.id];
}

async function canManageUser(client, actor, target) {
  if (!target || target.role === "CEO" ||
      (STAFF_ROLE_RANK[target.role] ?? -1) >=
        (STAFF_ROLE_RANK[actor.role] ?? -1)) {
    return false;
  }
  if (actor.role === "CEO") return true;
  if (actor.role === "ADMIN") return target.role !== "CEO";
  if (actor.role === "STATE_MANAGER") {
    const actorResult = await client.query(
      "SELECT operating_state FROM users WHERE id = $1",
      [actor.id]
    );
    return Boolean(
      actorResult.rows[0]?.operating_state &&
      actorResult.rows[0].operating_state === target.operating_state
    );
  }
  if (actor.role === "AGENT") {
    const result = await client.query(
      `SELECT 1
       FROM users
       WHERE recruited_by = $1 AND id = $2 AND role = 'CUSTOMER'`,
      [actor.id, target.id]
    );
    return result.rows.length > 0;
  }
  if (actor.role === "TEAM_LEADER") {
    const result = await client.query(
      `WITH RECURSIVE downline AS (
         SELECT id FROM users WHERE recruited_by = $1
         UNION ALL
         SELECT u.id
         FROM users u
         JOIN downline d ON u.recruited_by = d.id
       )
       SELECT 1 FROM downline WHERE id = $2`,
      [actor.id, target.id]
    );
    return result.rows.length > 0;
  }
  return false;
}

module.exports = { getVisibleUserIds, canManageUser };
