
const express = require("express");
const authenticateToken = require("../middleware/auth");
const pool = require("../config/database");

const router = express.Router();

router.get("/me", authenticateToken, (req, res) => {
  return res.json({
    success: true,
    message: "Authentication verified successfully.",
    user: req.user
  });

  router.patch("/me", authenticateToken, async (req, res) => {
    const updates = {};
    if (Object.prototype.hasOwnProperty.call(req.body, "full_name")) {
      updates.full_name = req.body.full_name;
    }
    if (Object.prototype.hasOwnProperty.call(req.body, "phone")) {
      updates.phone = req.body.phone;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No permitted profile fields supplied."
      });
    }

    if (updates.full_name !== undefined &&
        !String(updates.full_name).trim()) {
      return res.status(400).json({
        success: false,
        message: "Full name cannot be empty."
      });
    }

    try {
      const setParts = [];
      const values = [];
      let position = 1;

      if (updates.full_name !== undefined) {
        setParts.push(`full_name=$${position++}`);
        values.push(String(updates.full_name).trim());
      }
      if (updates.phone !== undefined) {
        const phone = updates.phone ? String(updates.phone).trim() : null;
        if (phone && (phone.length < 7 || phone.length > 30)) {
          return res.status(400).json({
            success: false,
            message: "Enter a valid phone number."
          });
        }
        setParts.push(`phone=$${position++}`);
        values.push(phone);
      }

      setParts.push("updated_at=NOW()");
      values.push(req.user.id);

      const result = await pool.query(
        `UPDATE users SET ${setParts.join(", ")}
         WHERE id=$${position}
         RETURNING id, full_name, email, phone, role, status, created_at, updated_at`,
        values
      );

      return res.json({
        success: true,
        message: "Profile updated successfully.",
        user: result.rows[0]
      });
    } catch (error) {
      if (error.code === "23505") {
        return res.status(409).json({
          success: false,
          message: "Phone number is already registered."
        });
      }
      console.error("Profile update error:", error.message);
      return res.status(500).json({
        success: false,
        message: "Unable to update profile."
      });
    }
  });
});

module.exports = router;
