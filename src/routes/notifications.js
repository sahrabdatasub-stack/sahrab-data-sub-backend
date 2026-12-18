const express = require("express");
const authenticateToken = require("../middleware/auth");
const pool = require("../config/database");
const { PREFERENCE_FIELDS } = require("../services/notifications");

const router = express.Router();
router.use(authenticateToken);

router.post("/fcm-token", async (req, res) => {
  const token = req.body?.fcm_token;
  if (typeof token !== "string" || token.trim().length < 20 ||
      token.trim().length > 4096) {
    return res.status(400).json({
      success: false,
      message: "A valid FCM token is required."
    });
  }

  try {
    await pool.query(
      `INSERT INTO user_fcm_tokens (fcm_token, user_id, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (fcm_token)
       DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = NOW()`,
      [token.trim(), req.user.id]
    );
    return res.status(201).json({
      success: true,
      message: "FCM token registered."
    });
  } catch (error) {
    console.error("FCM token registration failed:", error.code || "FCM_TOKEN_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to register FCM token."
    });
  }
});

router.put("/preferences", async (req, res) => {
  const updates = {};
  for (const field of PREFERENCE_FIELDS) {
    if (Object.hasOwn(req.body || {}, field)) {
      if (typeof req.body[field] !== "boolean") {
        return res.status(400).json({
          success: false,
          message: `Notification preference '${field}' must be a boolean.`
        });
      }
      updates[field] = req.body[field];
    }
  }
  if (!Object.keys(updates).length) {
    return res.status(400).json({
      success: false,
      message: "At least one notification preference is required."
    });
  }

  const fields = Object.keys(updates);
  const assignments = fields.map((field, index) =>
    `${field} = $${index + 2}`
  );
  try {
    const result = await pool.query(
      `INSERT INTO notification_preferences (user_id, ${fields.join(", ")})
       VALUES ($1, ${fields.map((_, index) => `$${index + 2}`).join(", ")})
       ON CONFLICT (user_id)
       DO UPDATE SET ${assignments.join(", ")}, updated_at = NOW()
       RETURNING ${PREFERENCE_FIELDS.join(", ")}`,
      [req.user.id, ...fields.map((field) => updates[field])]
    );
    return res.json({ success: true, preferences: result.rows[0] });
  } catch (error) {
    console.error("Notification preference update failed:", error.code || "NOTIFICATION_PREFERENCES_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to update notification preferences."
    });
  }
});

router.get("/", async (req, res) => {
  const limit = Number(req.query.limit || 50);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({
      success: false,
      message: "Limit must be an integer from 1 to 100."
    });
  }
  try {
    const result = await pool.query(
      `SELECT id, category, title, body, data, read_at, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [req.user.id, limit]
    );
    return res.json({
      success: true,
      notifications: result.rows
    });
  } catch (error) {
    console.error("Notification list failed:", error.code || "NOTIFICATIONS_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve notifications."
    });
  }
});

module.exports = router;
