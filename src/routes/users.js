const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const authenticateToken = require("../middleware/auth");
const { requireStaff } = require("../middleware/staffAuthorization");
const pool = require("../config/database");
const {
  canRecruit,
  isStaffRole
} = require("../services/staffPolicy");
const { canManageUser, getVisibleUserIds } = require("../services/userScope");
const {
  OTP_PURPOSES,
  OtpError,
  createAndSendOtp
} = require("../services/otp");
const { normalizeNigerianPhone } = require("../services/phone");
const {
  dispatchNotification,
  dispatchDashboardUpdate
} = require("../services/notifications");

const router = express.Router();
router.use(authenticateToken, requireStaff);

function sendError(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function validateIdentity({ name, email, phone }) {
  const fullName = typeof name === "string" ? name.trim() : "";
  const normalizedEmail = typeof email === "string"
    ? email.trim().toLowerCase()
    : "";
  const normalizedPhone = normalizeNigerianPhone(phone);
  if (!fullName || fullName.length > 150) {
    return { error: "Name is required and must be 150 characters or fewer." };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { error: "Enter a valid email address." };
  }
  if (!normalizedPhone) {
    return { error: "Enter a valid Nigerian phone number." };
  }
  return { fullName, normalizedEmail, normalizedPhone };
}

router.post("/create", async (req, res) => {
  const fullName = String(req.body?.full_name ?? req.body?.name ?? "").trim();
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const role = String(req.body?.role ?? "").trim().toUpperCase();
  const password = req.body?.password;
  const phone = req.body?.phone ? String(req.body.phone).trim() : null;

  if (!fullName || fullName.length > 150 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 8) {
    return sendError(res, 400, "Valid name, email and a password of at least 8 characters are required.");
  }
  if (!isStaffRole(role)) {
    return sendError(res, 400, "Invalid staff role.");
  }
  if (role === "CEO" || !canRecruit(req.user.role, role)) {
    return sendError(res, 403, "You may only create lower-level staff.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const actorResult = await client.query(
      `SELECT role, status, operating_state
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [req.user.id]
    );
    const actor = actorResult.rows[0];
    if (!actor || actor.status !== "ACTIVE" || actor.role !== req.user.role) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "Your account cannot create staff.");
    }

    let operatingState = null;
    if (["STATE_MANAGER", "TEAM_LEADER", "AGENT"].includes(role)) {
      if (["STATE_MANAGER", "TEAM_LEADER", "AGENT"].includes(actor.role)) {
        operatingState = actor.operating_state;
      } else {
        operatingState = String(req.body?.operating_state ?? "").trim() || null;
      }
      if (!operatingState) {
        await client.query("ROLLBACK");
        return sendError(res, 400, "An operating state is required for this role.");
      }
      if (actor.role === "STATE_MANAGER" &&
          operatingState !== actor.operating_state) {
        await client.query("ROLLBACK");
        return sendError(res, 403, "You may only create staff in your state.");
      }
    }

    let teamId = null;
    if (role === "AGENT" && actor.role === "TEAM_LEADER") {
      teamId = req.user.id;
    } else if (req.body?.team_id) {
      const team = await client.query(
        `SELECT id, operating_state
         FROM users
         WHERE id = $1 AND role = 'TEAM_LEADER' AND status = 'ACTIVE'`,
        [String(req.body.team_id)]
      );
      if (!team.rows.length ||
          (operatingState && team.rows[0].operating_state !== operatingState)) {
        await client.query("ROLLBACK");
        return sendError(res, 400, "Invalid team leader for this state.");
      }
      if (actor.role === "STATE_MANAGER") {
        const scoped = await canManageUser(
          client,
          req.user,
          { ...team.rows[0], role: "TEAM_LEADER" }
        );
        if (!scoped) {
          await client.query("ROLLBACK");
          return sendError(res, 403, "Team leader is outside your state.");
        }
      }
      teamId = team.rows[0].id;
    }

    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email) = $1
          OR ($2::varchar IS NOT NULL AND phone = $2)
       LIMIT 1`,
      [email, phone]
    );
    if (existing.rows.length) {
      await client.query("ROLLBACK");
      return sendError(res, 409, "Email or phone number is already registered.");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const created = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role, status,
        recruited_by, operating_state, team_id)
       VALUES ($1, $2, $3, $4, $5, 'ACTIVE', $6, $7, $8)
       RETURNING id, full_name, email, phone, role, status,
                 recruited_by, operating_state, team_id, created_at`,
      [
        fullName,
        email,
        phone,
        passwordHash,
        role,
        req.user.id,
        operatingState,
        teamId
      ]
    );
    await client.query(
      `INSERT INTO wallets (user_id, balance_kobo, currency)
       VALUES ($1, 0, 'NGN')`,
      [created.rows[0].id]
    );
    await client.query("COMMIT");
    return res.status(201).json({
      success: true,
      message: "Staff account created successfully.",
      user: created.rows[0]
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return sendError(res, 409, "Email or phone number is already registered.");
    }
    console.error("Staff creation failed:", error.code || "STAFF_CREATE_ERROR");
    return sendError(res, 500, "Unable to create staff account.");
  } finally {
    client.release();
  }
});

router.post("/create-customer", async (req, res) => {
  const identity = validateIdentity({
    name: req.body?.name,
    email: req.body?.email,
    phone: req.body?.phone
  });
  if (identity.error) return sendError(res, 400, identity.error);

  const client = await pool.connect();
  let created;
  try {
    await client.query("BEGIN");
    const actorResult = await client.query(
      `SELECT role, status, operating_state
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [req.user.id]
    );
    const actor = actorResult.rows[0];
    if (!actor || actor.status !== "ACTIVE" || actor.role !== req.user.role) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "Your account cannot create customers.");
    }
    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email) = $1 OR phone = $2
       LIMIT 1`,
      [identity.normalizedEmail, identity.normalizedPhone]
    );
    if (existing.rows.length) {
      await client.query("ROLLBACK");
      return sendError(res, 409, "Email or phone number is already registered.");
    }

    const passwordHash = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), 12);
    const result = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role, status,
        recruited_by, operating_state, must_set_password)
       VALUES ($1, $2, $3, $4, 'CUSTOMER', 'INACTIVE', $5, $6, TRUE)
       RETURNING id, full_name, email, phone, role, status, recruited_by,
                 operating_state, created_at`,
      [
        identity.fullName,
        identity.normalizedEmail,
        identity.normalizedPhone,
        passwordHash,
        req.user.id,
        actor.operating_state
      ]
    );
    created = result.rows[0];
    await client.query(
      `INSERT INTO wallets (user_id, balance_kobo, currency)
       VALUES ($1, 0, 'NGN')`,
      [created.id]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return sendError(res, 409, "Email or phone number is already registered.");
    }
    console.error("Customer creation failed:", error.code || "CUSTOMER_CREATE_ERROR");
    return sendError(res, 500, "Unable to create customer account.");
  } finally {
    client.release();
  }

  dispatchNotification(
    pool,
    req.user.id,
    "team_updates",
    "New customer created",
    `${created.full_name} joined your team.`,
    { type: "CUSTOMER_CREATED", customer_id: created.id }
  );
  dispatchDashboardUpdate(pool, created.id, {
    type: "DASHBOARD_UPDATE",
    event: "CUSTOMER_CREATED",
    customer_id: created.id
  });
  try {
    await createAndSendOtp(
      pool,
      created.id,
      OTP_PURPOSES.CUSTOMER_ACTIVATION
    );
  } catch (error) {
    if (error instanceof OtpError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: "Customer created but the activation email could not be sent. Request a new code."
      });
    }
    console.error("Customer activation email failed:", error.code || "OTP_ERROR");
    return sendError(res, 503, "Customer created but the activation email could not be sent.");
  }
  return res.status(201).json({
    success: true,
    message: "Customer created. An activation code was sent by email.",
    user: created
  });
});

router.get("/my-team", async (req, res) => {
  try {
    const ids = await getVisibleUserIds(pool, req.user);
    if (!ids.length) {
      return res.json({ success: true, users: [], count: 0 });
    }
    const result = await pool.query(
      `SELECT id, full_name, email, phone, role, status,
              recruited_by, operating_state, team_id, created_at
       FROM users
       WHERE id = ANY($1::uuid[])
       ORDER BY created_at DESC`,
      [ids]
    );
    return res.json({
      success: true,
      users: result.rows,
      count: result.rows.length
    });
  } catch (error) {
    console.error("Team listing failed:", error.code || "TEAM_LIST_ERROR");
    return sendError(res, 500, "Unable to retrieve your team.");
  }
});

router.patch("/:id/deactivate", async (req, res) => {
  const userId = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
    return sendError(res, 400, "Invalid user ID.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, role, status, operating_state
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [userId]
    );
    if (!result.rows.length) {
      await client.query("ROLLBACK");
      return sendError(res, 404, "User not found.");
    }
    const target = result.rows[0];
    if (!(await canManageUser(client, req.user, target))) {
      await client.query("ROLLBACK");
      return sendError(res, 403, "You may only deactivate lower-level users in your scope.");
    }
    const updated = await client.query(
      `UPDATE users
       SET status = 'SUSPENDED', updated_at = NOW()
       WHERE id = $1
       RETURNING id, full_name, email, role, status`,
      [userId]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "User deactivated.",
      user: updated.rows[0]
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("User deactivation failed:", error.code || "USER_DEACTIVATE_ERROR");
    return sendError(res, 500, "Unable to deactivate user.");
  } finally {
    client.release();
  }
});

module.exports = router;
