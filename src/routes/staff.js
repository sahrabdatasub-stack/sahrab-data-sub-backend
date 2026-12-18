const express = require("express");
const bcrypt = require("bcryptjs");
const authenticateToken = require("../middleware/auth");
const { requireStaff } = require("../middleware/staffAuthorization");
const pool = require("../config/database");
const {
  isStaffRole,
  canRecruit,
  isHigherRole
} = require("../services/staffPolicy");

const router = express.Router();

router.use(authenticateToken, requireStaff);

function publicStaff(row) {
  if (!row) {
    return row;
  }

  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    status: row.status,
    recruited_by: row.recruited_by,
    operating_state: row.operating_state,
    team_id: row.team_id,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}

async function getDownlineIds(client, staffId) {
  const result = await client.query(
    `WITH RECURSIVE downline AS (
       SELECT id FROM users WHERE recruited_by = $1
       UNION ALL
       SELECT u.id
       FROM users u
       JOIN downline d ON u.recruited_by = d.id
     )
     SELECT id FROM downline`,
    [staffId]
  );

  return result.rows.map((row) => row.id);
}

async function actorCanSee(client, actor, targetId) {
  if (actor.role === "CEO") {
    return true;
  }

  if (actor.id === targetId) {
    return true;
  }

  if (actor.role === "ADMIN") {
    const target = await client.query(
      "SELECT role FROM users WHERE id = $1",
      [targetId]
    );
    return target.rows.length > 0 && target.rows[0].role !== "CEO";
  }

  if (actor.role === "STATE_MANAGER") {
    const state = await client.query(
      `SELECT manager.operating_state AS actor_state,
              target.operating_state AS target_state
       FROM users manager
       JOIN users target ON target.id = $2
       WHERE manager.id = $1`,
      [actor.id, targetId]
    );
    return Boolean(
      state.rows[0]?.actor_state &&
      state.rows[0].actor_state === state.rows[0].target_state
    );
  }

  const downlineIds = await getDownlineIds(client, actor.id);
  return downlineIds.includes(targetId);
}

async function audit(client, actorId, targetId, action, metadata = {}) {
  await client.query(
    `INSERT INTO staff_audit_log
     (actor_id, target_staff_id, action, metadata)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [actorId, targetId, action, JSON.stringify(metadata)]
  );
}

async function recruitStaff(req, res) {
  const {
    full_name,
    email,
    phone,
    password,
    role,
    operating_state,
    team_id
  } = req.body;

  if (!full_name || !email || !password || !role) {
    return sendError(res, 400, "Full name, email, password and role are required.");
  }

  if (typeof password !== "string" || password.length < 8) {
    return sendError(res, 400, "Password must contain at least 8 characters.");
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return sendError(res, 400, "Enter a valid email address.");
  }

  const requestedRole = String(role).trim().toUpperCase();
  if (!isStaffRole(requestedRole) || requestedRole === "CEO") {
    return sendError(res, 400, "Invalid staff role.");
  }

  if (!canRecruit(req.user.role, requestedRole)) {
    return sendError(res, 403, "You are not permitted to recruit this role.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const recruiter = await client.query(
      `SELECT id, role, status, operating_state
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [req.user.id]
    );

    if (recruiter.rows.length === 0 || recruiter.rows[0].status !== "ACTIVE") {
      await client.query("ROLLBACK");
      return sendError(res, 403, "Recruiter account is not active.");
    }

    if (recruiter.rows[0].role !== req.user.role ||
        !canRecruit(recruiter.rows[0].role, requestedRole)) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "Recruitment permission denied.");
    }

    let resolvedOperatingState = operating_state
      ? String(operating_state).trim()
      : null;
    if (["STATE_MANAGER", "TEAM_LEADER", "AGENT"].includes(requestedRole)) {
      if (["STATE_MANAGER", "TEAM_LEADER", "AGENT"].includes(req.user.role)) {
        resolvedOperatingState = recruiter.rows[0].operating_state;
      }
      if (!resolvedOperatingState) {
        await client.query("ROLLBACK");
        return sendError(res, 400, "An operating state is required for this role.");
      }
      if (req.user.role === "STATE_MANAGER" &&
          resolvedOperatingState !== recruiter.rows[0].operating_state) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "You may only recruit staff in your state.");
      }
    }

    const normalizedPhone = phone ? String(phone).trim() : null;
    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email) = $1
          OR ($2::varchar IS NOT NULL AND phone = $2)
       LIMIT 1`,
      [normalizedEmail, normalizedPhone]
    );

    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");
      return sendError(res, 409, "Email or phone number is already registered.");
    }

    let resolvedTeamId = null;
    if (team_id) {
      const teamResult = await client.query(
        `SELECT id, role
         FROM users
         WHERE id = $1
           AND role = 'TEAM_LEADER'
           AND status = 'ACTIVE'`,
        [String(team_id)]
      );

      if (teamResult.rows.length === 0) {
        await client.query("ROLLBACK");
        return sendError(res, 400, "Invalid team leader.");
      }

      const teamInScope = await actorCanSee(client, req.user, team_id);
      if (!teamInScope) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "Team leader is outside your organizational scope.");
      }
      resolvedTeamId = team_id;
    } else if (requestedRole === "AGENT" && req.user.role === "TEAM_LEADER") {
      resolvedTeamId = req.user.id;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const created = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role, status,
        recruited_by, operating_state, team_id)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8)
       RETURNING id, full_name, email, phone, role, status,
                 recruited_by, operating_state, team_id, created_at, updated_at`,
      [
        String(full_name).trim(),
        normalizedEmail,
        normalizedPhone,
        passwordHash,
        requestedRole,
        req.user.id,
        resolvedOperatingState,
        resolvedTeamId
      ]
    );

    await client.query(
      `INSERT INTO wallets (user_id, balance_kobo, currency)
       VALUES ($1, 0, 'NGN')`,
      [created.rows[0].id]
    );

    await audit(client, req.user.id, created.rows[0].id, "STAFF_RECRUITED", {
      role: requestedRole
    });

    await client.query("COMMIT");
    return res.status(201).json({
      success: true,
      message: "Staff account created successfully.",
      staff: publicStaff(created.rows[0])
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return sendError(res, 409, "Email or phone number is already registered.");
    }
    console.error("Staff recruitment error:", error.message);
    return sendError(res, 500, "Unable to create staff account.");
  } finally {
    client.release();
  }
}

router.post("/recruit", recruitStaff);
router.post("/", recruitStaff);

router.get("/", async (req, res) => {
  try {
    const role = req.query.role ? String(req.query.role).toUpperCase() : null;
    const status = req.query.status ? String(req.query.status).toUpperCase() : null;

    if (role && (!isStaffRole(role) || role === "CEO" && req.user.role !== "CEO")) {
      return sendError(res, 400, "Invalid staff role filter.");
    }
    if (status && !["ACTIVE", "SUSPENDED", "PENDING"].includes(status)) {
      return sendError(res, 400, "Invalid staff status filter.");
    }

    let rows;
    if (req.user.role === "CEO") {
      const result = await pool.query(
        `SELECT id, full_name, email, phone, role, status,
                recruited_by, operating_state, team_id, created_at, updated_at
         FROM users
         WHERE role IN ('ADMIN','STATE_MANAGER','TEAM_LEADER','AGENT')
           AND ($1::text IS NULL OR role = $1)
           AND ($2::text IS NULL OR status = $2)
         ORDER BY created_at DESC`,
        [role, status]
      );
      rows = result.rows;
    } else {
      const ids = await getDownlineIds(pool, req.user.id);
      ids.unshift(req.user.id);
      const result = await pool.query(
        `SELECT id, full_name, email, phone, role, status,
                recruited_by, operating_state, team_id, created_at, updated_at
         FROM users
         WHERE id = ANY($1::uuid[])
           AND role <> 'CUSTOMER'
           AND ($2::text IS NULL OR role = $2)
           AND ($3::text IS NULL OR status = $3)
         ORDER BY created_at DESC`,
        [ids, role, status]
      );
      rows = result.rows;
    }

    return res.json({
      success: true,
      staff: rows.map(publicStaff),
      count: rows.length
    });
  } catch (error) {
    console.error("Staff list error:", error.message);
    return sendError(res, 500, "Unable to retrieve staff.");
  }
});

async function getAndCheckStaff(req, res, next) {
  try {
    const inScope = await actorCanSee(pool, req.user, req.params.id);
    if (!inScope) {
      return sendError(res, 403, "Staff record is outside your organizational scope.");
    }

    const result = await pool.query(
      `SELECT id, full_name, email, phone, role, status,
              recruited_by, operating_state, team_id, created_at, updated_at
       FROM users WHERE id = $1 AND role <> 'CUSTOMER'`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return sendError(res, 404, "Staff member not found.");
    }
    req.staff = result.rows[0];
    return next();
  } catch (error) {
    console.error("Staff scope error:", error.message);
    return sendError(res, 500, "Unable to verify staff access.");
  }
}

router.get("/statistics", async (req, res) => {
  try {
    let staffIds;
    if (req.user.role === "CEO") {
      const result = await pool.query(
        `SELECT id FROM users
         WHERE role IN ('CEO','ADMIN','STATE_MANAGER','TEAM_LEADER','AGENT')`
      );
      staffIds = result.rows.map((row) => row.id);
    } else {
      staffIds = await getDownlineIds(pool, req.user.id);
      staffIds.unshift(req.user.id);
    }

    if (staffIds.length === 0) {
      staffIds = [req.user.id];
    }

    const [totals, roles, direct, downline] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status='ACTIVE')::int AS active,
                COUNT(*) FILTER (WHERE status='SUSPENDED')::int AS suspended
         FROM users WHERE id = ANY($1::uuid[])`,
        [staffIds]
      ),
      pool.query(
        `SELECT role, COUNT(*)::int AS count
         FROM users WHERE id = ANY($1::uuid[])
         GROUP BY role ORDER BY role`,
        [staffIds]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS count
         FROM users WHERE recruited_by = $1`,
        [req.user.id]
      ),
      pool.query(
        `WITH RECURSIVE downline AS (
           SELECT id FROM users WHERE recruited_by = $1
           UNION ALL
           SELECT u.id FROM users u JOIN downline d ON u.recruited_by=d.id
         )
         SELECT COUNT(*)::int AS count FROM downline`,
        [req.user.id]
      )
    ]);

    return res.json({
      success: true,
      statistics: {
        total: totals.rows[0].total,
        active: totals.rows[0].active,
        suspended: totals.rows[0].suspended,
        by_role: roles.rows,
        direct_recruits: direct.rows[0].count,
        downline_count: req.user.role === "CEO"
          ? null
          : downline.rows[0].count
      }
    });
  } catch (error) {
    console.error("Staff statistics error:", error.message);
    return sendError(res, 500, "Unable to retrieve staff statistics.");
  }
});

router.get("/:id", getAndCheckStaff, async (req, res) => {
  return res.json({ success: true, staff: publicStaff(req.staff) });
});

router.get("/:id/direct-recruits", getAndCheckStaff, async (req, res) => {
  const result = await pool.query(
    `SELECT id, full_name, email, phone, role, status,
            recruited_by, operating_state, team_id, created_at, updated_at
     FROM users
     WHERE recruited_by = $1
       AND role <> 'CUSTOMER'
     ORDER BY created_at DESC`,
    [req.params.id]
  );
  return res.json({
    success: true,
    staff: result.rows.map(publicStaff),
    count: result.rows.length
  });
});

router.get("/:id/downline", getAndCheckStaff, async (req, res) => {
  const result = await pool.query(
    `WITH RECURSIVE downline AS (
       SELECT id, recruited_by, full_name, email, phone, role, status,
              operating_state, team_id, created_at, updated_at, 1 AS depth
       FROM users
       WHERE recruited_by = $1
       UNION ALL
       SELECT u.id, u.recruited_by, u.full_name, u.email, u.phone, u.role,
              u.status, u.operating_state, u.team_id, u.created_at,
              u.updated_at, d.depth + 1
       FROM users u
       JOIN downline d ON u.recruited_by = d.id
     )
     SELECT * FROM downline ORDER BY depth, created_at`,
    [req.params.id]
  );
  return res.json({
    success: true,
    downline: result.rows.map((row) => ({ ...publicStaff(row), depth: row.depth })),
    count: result.rows.length
  });
});

router.patch("/:id", getAndCheckStaff, async (req, res) => {
  const allowed = ["full_name", "phone", "role", "operating_state", "team_id"];
  const updates = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(req.body, key)) {
      updates[key] = req.body[key];
    }
  }

  if (Object.keys(updates).length === 0) {
    return sendError(res, 400, "No permitted profile fields supplied.");
  }

  if (req.params.id === req.user.id) {
    return sendError(res, 403, "Staff cannot promote or modify their own role.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const target = await client.query(
      `SELECT id, role, recruited_by FROM users WHERE id=$1 FOR UPDATE`,
      [req.params.id]
    );

    if (target.rows.length === 0) {
      await client.query("ROLLBACK");
      return sendError(res, 404, "Staff member not found.");
    }

    if (
      target.rows[0].role === "CEO" ||
      !isHigherRole(req.user.role, target.rows[0].role)
    ) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "You may only modify lower-level staff.");
    }

    const setParts = [];
    const values = [];
    let position = 1;

    if (updates.full_name !== undefined) {
      if (!String(updates.full_name).trim()) {
        await client.query("ROLLBACK");
        return sendError(res, 400, "Full name cannot be empty.");
      }
      setParts.push(`full_name=$${position++}`);
      values.push(String(updates.full_name).trim());
    }
    if (updates.phone !== undefined) {
      setParts.push(`phone=$${position++}`);
      values.push(updates.phone ? String(updates.phone).trim() : null);
    }
    if (updates.operating_state !== undefined) {
      if (["STATE_MANAGER", "TEAM_LEADER", "AGENT"].includes(req.user.role)) {
        const actorState = await client.query(
          "SELECT operating_state FROM users WHERE id = $1",
          [req.user.id]
        );
        if (
          !actorState.rows[0]?.operating_state ||
          String(updates.operating_state || "").trim() !==
            actorState.rows[0].operating_state
        ) {
          await client.query("ROLLBACK");
          return sendError(res, 403, "You cannot change staff state outside your own scope.");
        }
      }
      setParts.push(`operating_state=$${position++}`);
      values.push(updates.operating_state ? String(updates.operating_state).trim() : null);
    }
    if (updates.team_id !== undefined) {
      if (updates.team_id) {
        const team = await client.query(
          `SELECT id FROM users
           WHERE id=$1 AND role='TEAM_LEADER' AND status='ACTIVE'`,
          [String(updates.team_id)]
        );
        if (team.rows.length === 0) {
          await client.query("ROLLBACK");
          return sendError(res, 400, "Invalid team leader.");
        }
      }
      setParts.push(`team_id=$${position++}`);
      values.push(updates.team_id ? String(updates.team_id) : null);
    }
    if (updates.role !== undefined) {
      const nextRole = String(updates.role).toUpperCase();
      if (nextRole === "CEO" || !isStaffRole(nextRole)) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "Invalid role assignment.");
      }
      if (!canRecruit(req.user.role, nextRole)) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "You are not permitted to assign this role.");
      }

      const recruiter = await client.query(
        `SELECT role FROM users WHERE id=$1`,
        [target.rows[0].recruited_by]
      );
      if (recruiter.rows.length > 0 &&
          !canRecruit(recruiter.rows[0].role, nextRole)) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "Role is incompatible with the recruiter hierarchy.");
      }

      setParts.push(`role=$${position++}`);
      values.push(nextRole);
    }

    setParts.push("updated_at=NOW()");
    values.push(req.params.id);

    const updated = await client.query(
      `UPDATE users SET ${setParts.join(", ")}
       WHERE id=$${position}
       RETURNING id, full_name, email, phone, role, status,
                 recruited_by, operating_state, team_id, created_at, updated_at`,
      values
    );

    await audit(client, req.user.id, req.params.id, "STAFF_PROFILE_UPDATED", {
      changed_fields: Object.keys(updates)
    });

    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Staff profile updated.",
      staff: publicStaff(updated.rows[0])
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return sendError(res, 409, "Email or phone number is already registered.");
    }
    console.error("Staff update error:", error.message);
    return sendError(res, 500, "Unable to update staff profile.");
  } finally {
    client.release();
  }
});

async function setStaffStatus(req, res, nextStatus) {
  if (req.params.id === req.user.id) {
    return sendError(res, 403, "Staff cannot change their own account status.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const target = await client.query(
      `SELECT id, role, status FROM users WHERE id=$1 FOR UPDATE`,
      [req.params.id]
    );
    if (target.rows.length === 0) {
      await client.query("ROLLBACK");
      return sendError(res, 404, "Staff member not found.");
    }
    if (
      target.rows[0].role === "CEO" ||
      !isHigherRole(req.user.role, target.rows[0].role)
    ) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "You may only manage lower-level staff.");
    }

    const updated = await client.query(
      `UPDATE users SET status=$1, updated_at=NOW()
       WHERE id=$2
       RETURNING id, full_name, email, phone, role, status,
                 recruited_by, operating_state, team_id, created_at, updated_at`,
      [nextStatus, req.params.id]
    );
    const action = nextStatus === "ACTIVE"
      ? "STAFF_REACTIVATED"
      : "STAFF_SUSPENDED";
    await audit(client, req.user.id, req.params.id, action, {});
    await client.query("COMMIT");

    return res.json({
      success: true,
      message: nextStatus === "ACTIVE"
        ? "Staff account reactivated."
        : "Staff account suspended.",
      staff: publicStaff(updated.rows[0])
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Staff status error:", error.message);
    return sendError(res, 500, "Unable to change staff status.");
  } finally {
    client.release();
  }
}

router.patch("/:id/suspend", getAndCheckStaff, (req, res) =>
  setStaffStatus(req, res, "SUSPENDED")
);

router.patch("/:id/reactivate", getAndCheckStaff, (req, res) =>
  setStaffStatus(req, res, "ACTIVE")
);

router.patch("/:id/activate", getAndCheckStaff, (req, res) =>
  setStaffStatus(req, res, "ACTIVE")
);

router.get("/:id/activity", getAndCheckStaff, async (req, res) => {
  const result = await pool.query(
    `SELECT id, actor_id, target_staff_id, action, metadata, created_at
     FROM staff_audit_log
     WHERE target_staff_id=$1
     ORDER BY created_at DESC
     LIMIT 100`,
    [req.params.id]
  );
  return res.json({ success: true, activity: result.rows });
});

router.get("/:id/performance", getAndCheckStaff, async (req, res) => {
  const result = await pool.query(
    `SELECT
       COUNT(*)::int AS transaction_count,
       COUNT(*) FILTER (WHERE status='SUCCESSFUL')::int AS successful_count,
       COUNT(*) FILTER (WHERE status='FAILED')::int AS failed_count,
       COUNT(*) FILTER (WHERE status='PENDING')::int AS pending_count,
       COALESCE(SUM(amount_kobo) FILTER (WHERE status='SUCCESSFUL'), 0)::text AS successful_amount_kobo
     FROM transactions
     WHERE user_id=$1`,
    [req.params.id]
  );

  const row = result.rows[0];
  const successfulAmount = Number(row.successful_amount_kobo);
  if (!Number.isSafeInteger(successfulAmount)) {
    return sendError(res, 500, "Transaction totals exceed supported limits.");
  }

  return res.json({
    success: true,
    performance: {
      transaction_count: row.transaction_count,
      successful_count: row.successful_count,
      failed_count: row.failed_count,
      pending_count: row.pending_count,
      successful_amount_kobo: successfulAmount
    }
  });
});

router.get("/:id/recruitment-history", getAndCheckStaff, async (req, res) => {
  const result = await pool.query(
    `SELECT id, actor_id, target_staff_id, action, metadata, created_at
     FROM staff_audit_log
     WHERE actor_id=$1 AND action='STAFF_RECRUITED'
     ORDER BY created_at DESC`,
    [req.params.id]
  );
  return res.json({
    success: true,
    recruitment_history: result.rows
  });
});

module.exports = router;
