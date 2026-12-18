const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const pool = require("../config/database");
const authenticateToken = require("../middleware/auth");
const { ROLE_LEVELS } = require("../services/staffPolicy");
const {
  normalizePin,
  hashPin,
  verifyPinWithLock
} = require("../services/accountSecurity");
const {
  OTP_PURPOSES,
  OtpError,
  normalizeNigerianPhone,
  createAndSendOtp,
  verifyOtpWithClient
} = require("../services/otp");

const router = express.Router();

function createToken(user) {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured.");
  }

  return jwt.sign(
    { id: user.id, role: user.role, level: ROLE_LEVELS[user.role] },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function sendOtpRequestError(res, error, fallbackMessage) {
  if (error instanceof OtpError) {
    return res.status(error.status).json({
      success: false,
      code: error.code,
      message: error.message
    });
  }
  console.error("OTP request failed:", error.code || "OTP_ERROR");
  return res.status(500).json({
    success: false,
    message: fallbackMessage
  });
}

router.post("/register", async (req, res) => {
  const { full_name, email, phone, password } = req.body;

  if (!full_name || !email || !phone || !password) {
    return res.status(400).json({
      success: false,
      message: "Full name, email, phone and password are required."
    });
  }
  if (typeof password !== "string" || password.length < 8) {
    return res.status(400).json({
      success: false,
      message: "Password must contain at least 8 characters."
    });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const normalizedPhone = normalizeNigerianPhone(phone);

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid email address."
    });
  }
  if (!normalizedPhone) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid Nigerian phone number."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email)=$1
          OR ($2::varchar IS NOT NULL AND phone=$2)
       LIMIT 1`,
      [normalizedEmail, normalizedPhone]
    );
    if (existing.rows.length > 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "Email or phone number is already registered."
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await client.query(
      `INSERT INTO users
       (full_name, email, phone, password_hash, role, status)
       VALUES ($1, $2, $3, $4, 'CUSTOMER', 'PENDING')
       RETURNING id, full_name, email, phone, role, status, created_at`,
      [
        String(full_name).trim(),
        normalizedEmail,
        normalizedPhone,
        passwordHash
      ]
    );
    const user = result.rows[0];

    await client.query(
      `INSERT INTO wallets (user_id, balance_kobo, currency)
       VALUES ($1, 0, 'NGN')`,
      [user.id]
    );
    await client.query("COMMIT");

    try {
      await createAndSendOtp(
        pool,
        user.id,
        OTP_PURPOSES.CUSTOMER_ACTIVATION
      );
    } catch (error) {
      console.error("Activation OTP delivery failed:", error.code || "OTP_ERROR");
      return res.status(error.status || 503).json({
        success: false,
        code: error.code || "OTP_DELIVERY_UNAVAILABLE",
        message: "Account created but activation SMS could not be sent. Request a new code."
      });
    }

    return res.status(201).json({
      success: true,
      message: "Account created. Enter the SMS code to activate it.",
      activation_required: true,
      user
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "Email or phone number is already registered."
      });
    }
    console.error("Registration error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to create account."
    });
  } finally {
    client.release();
  }
});

router.post("/login", async (req, res) => {
  const { email, password } = req.body || {};

  if (!email || !password || typeof password !== "string") {
    return res.status(400).json({
      success: false,
      message: "Email and password are required."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id, full_name, email, phone, password_hash, role, status,
              operating_state
       FROM users
       WHERE LOWER(email)=$1`,
      [String(email).trim().toLowerCase()]
    );
    const user = result.rows[0];
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    if (user.status !== "ACTIVE") {
      return res.status(403).json({
        success: false,
        message: "This account is not active."
      });
    }

    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password."
      });
    }

    const token = createToken(user);
    delete user.password_hash;
    user.level = ROLE_LEVELS[user.role];

    return res.json({
      success: true,
      message: "Login successful.",
      token,
      user
    });
  } catch (error) {
    console.error("LOGIN ERROR:", error);
    return res.status(500).json({
      success: false,
      message: process.env.NODE_ENV === "production"
        ? "Unable to login."
        : error.message
    });
  }
});

router.post("/activation/request", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid email address."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id
       FROM users
       WHERE LOWER(email) = $1
         AND role = 'CUSTOMER'
         AND status IN ('PENDING', 'INACTIVE')
         AND phone IS NOT NULL`,
      [email]
    );
    if (result.rows.length) {
      await createAndSendOtp(
        pool,
        result.rows[0].id,
        OTP_PURPOSES.CUSTOMER_ACTIVATION
      );
    }
    return res.status(202).json({
      success: true,
      message: "If the account needs activation, an SMS code has been sent."
    });
  } catch (error) {
    return sendOtpRequestError(
      res,
      error,
      "Unable to request an activation code."
    );
  }
});

router.post("/activate", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const code = String(req.body.otp || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({
      success: false,
      message: "A valid email address and 6-digit code are required."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query(
      `SELECT id, status, must_set_password
       FROM users
       WHERE LOWER(email) = $1 AND role = 'CUSTOMER'
       FOR UPDATE`,
      [email]
    );
    if (!userResult.rows.length ||
        !["PENDING", "INACTIVE"].includes(userResult.rows[0].status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Account activation code is invalid or expired."
      });
    }

    const user = userResult.rows[0];
    if (user.must_set_password &&
        (typeof req.body.new_password !== "string" ||
         req.body.new_password.length < 8)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "A new password of at least 8 characters is required to activate this account."
      });
    }
    const verification = await verifyOtpWithClient(
      client,
      user.id,
      OTP_PURPOSES.CUSTOMER_ACTIVATION,
      code
    );
    if (!verification.valid) {
      await client.query("COMMIT");
      return res.status(
        verification.code === "OTP_ATTEMPTS_EXCEEDED" ? 429 : 400
      ).json({
        success: false,
        message: verification.code === "OTP_ATTEMPTS_EXCEEDED"
          ? "Too many incorrect codes. Request a new code."
          : "Account activation code is invalid or expired."
      });
    }

    await client.query(
      `UPDATE users
       SET status = 'ACTIVE',
           password_hash = CASE WHEN must_set_password THEN $2 ELSE password_hash END,
           must_set_password = FALSE,
           updated_at = NOW()
       WHERE id = $1`,
      [
        user.id,
        user.must_set_password
          ? await bcrypt.hash(req.body.new_password, 12)
          : null
      ]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Account activated. You can now log in."
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof OtpError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("Customer activation failed:", error.code || "ACTIVATION_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to activate account."
    });
  } finally {
    client.release();
  }
});

router.post("/pin/forgot/request", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid email address."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id
       FROM users
       WHERE LOWER(email) = $1
         AND role = 'CUSTOMER'
         AND status = 'ACTIVE'
         AND phone IS NOT NULL`,
      [email]
    );
    if (result.rows.length) {
      await createAndSendOtp(pool, result.rows[0].id, OTP_PURPOSES.FORGOT_PIN);
    }
    return res.status(202).json({
      success: true,
      message: "If the account is eligible, a PIN reset code has been sent."
    });
  } catch (error) {
    return sendOtpRequestError(
      res,
      error,
      "Unable to request a PIN reset code."
    );
  }
});

router.post("/pin/forgot/verify", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const code = String(req.body.otp || "").trim();
  const pin = normalizePin(req.body.new_pin);
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    !/^\d{6}$/.test(code) ||
    !pin
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid email, 6-digit code and 4-6 digit new PIN are required."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const userResult = await client.query(
      `SELECT id
       FROM users
       WHERE LOWER(email) = $1
         AND role = 'CUSTOMER'
         AND status = 'ACTIVE'
       FOR UPDATE`,
      [email]
    );
    if (!userResult.rows.length) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "PIN reset code is invalid or expired."
      });
    }

    const userId = userResult.rows[0].id;
    const verification = await verifyOtpWithClient(
      client,
      userId,
      OTP_PURPOSES.FORGOT_PIN,
      code
    );
    if (!verification.valid) {
      await client.query("COMMIT");
      return res.status(
        verification.code === "OTP_ATTEMPTS_EXCEEDED" ? 429 : 400
      ).json({
        success: false,
        message: verification.code === "OTP_ATTEMPTS_EXCEEDED"
          ? "Too many incorrect codes. Request a new code."
          : "PIN reset code is invalid or expired."
      });
    }

    await client.query(
      `UPDATE users
       SET transaction_pin_hash = $1,
           pin_failed_attempts = 0,
           pin_locked_until = NULL,
           transaction_pin_updated_at = NOW(),
           updated_at = NOW()
       WHERE id = $2`,
      [await hashPin(pin), userId]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Transaction PIN reset successfully."
    });
  } catch (error) {
    await client.query("ROLLBACK");
    if (error instanceof OtpError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("Forgot PIN verification failed:", error.code || "PIN_RESET_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to reset transaction PIN."
    });
  } finally {
    client.release();
  }
});

router.patch("/profile", authenticateToken, async (req, res) => {
  const fullName = req.body.full_name;
  const phone = req.body.phone;

  if (fullName === undefined && phone === undefined) {
    return res.status(400).json({
      success: false,
      message: "No permitted profile fields supplied."
    });
  }
  if (fullName !== undefined && !String(fullName).trim()) {
    return res.status(400).json({
      success: false,
      message: "Full name cannot be empty."
    });
  }

  const normalizedPhone = phone === undefined
    ? undefined
    : (phone ? String(phone).trim() : null);
  if (normalizedPhone &&
      (normalizedPhone.length < 7 || normalizedPhone.length > 30)) {
    return res.status(400).json({
      success: false,
      message: "Enter a valid phone number."
    });
  }

  try {
    const setParts = [];
    const values = [];
    let position = 1;
    if (fullName !== undefined) {
      setParts.push(`full_name=$${position++}`);
      values.push(String(fullName).trim());
    }
    if (normalizedPhone !== undefined) {
      setParts.push(`phone=$${position++}`);
      values.push(normalizedPhone);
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
        message: "Email or phone number is already registered."
      });
    }
    console.error("Profile update error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to update profile."
    });
  }
});

router.post("/password/change", authenticateToken, async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!current_password || !new_password) {
    return res.status(400).json({
      success: false,
      message: "Current password and new password are required."
    });
  }
  if (typeof new_password !== "string" || new_password.length < 8) {
    return res.status(400).json({
      success: false,
      message: "New password must contain at least 8 characters."
    });
  }

  try {
    const result = await pool.query(
      "SELECT password_hash FROM users WHERE id=$1",
      [req.user.id]
    );
    if (!result.rows.length ||
        !await bcrypt.compare(current_password, result.rows[0].password_hash)) {
      return res.status(401).json({
        success: false,
        message: "Current password is incorrect."
      });
    }
    await pool.query(
      "UPDATE users SET password_hash=$1, updated_at=NOW() WHERE id=$2",
      [await bcrypt.hash(new_password, 12), req.user.id]
    );
    return res.json({
      success: true,
      message: "Password changed successfully."
    });
  } catch (error) {
    console.error("Password change error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to change password."
    });
  }
});

router.post("/pin/set", authenticateToken, async (req, res) => {
  const pin = normalizePin(req.body.pin);
  const password = req.body.password;
  if (!pin || !password) {
    return res.status(400).json({
      success: false,
      message: "A 4-6 digit PIN and current password are required."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT password_hash, transaction_pin_hash
       FROM users WHERE id=$1 FOR UPDATE`,
      [req.user.id]
    );
    if (!result.rows.length ||
        !await bcrypt.compare(password, result.rows[0].password_hash)) {
      await client.query("ROLLBACK");
      return res.status(401).json({
        success: false,
        message: "Current password is incorrect."
      });
    }
    if (result.rows[0].transaction_pin_hash) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        success: false,
        message: "Transaction PIN is already set."
      });
    }
    await client.query(
      `UPDATE users
       SET transaction_pin_hash=$1,
           pin_failed_attempts=0,
           pin_locked_until=NULL,
           transaction_pin_updated_at=NOW(),
           updated_at=NOW()
       WHERE id=$2`,
      [await hashPin(pin), req.user.id]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Transaction PIN set successfully."
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("PIN setup error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to set transaction PIN."
    });
  } finally {
    client.release();
  }
});

router.post("/pin/change", authenticateToken, async (req, res) => {
  const oldPin = normalizePin(req.body.old_pin);
  const newPin = normalizePin(req.body.new_pin);
  if (!oldPin || !newPin) {
    return res.status(400).json({
      success: false,
      message: "Old and new PIN must contain 4-6 digits."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const verification = await verifyPinWithLock(client, req.user.id, oldPin);
    if (!verification.valid) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        success: false,
        message: verification.code === "PIN_LOCKED"
          ? "Transaction PIN is temporarily locked."
          : "Old transaction PIN is incorrect."
      });
    }
    await client.query(
      `UPDATE users
       SET transaction_pin_hash=$1,
           pin_failed_attempts=0,
           pin_locked_until=NULL,
           transaction_pin_updated_at=NOW(),
           updated_at=NOW()
       WHERE id=$2`,
      [await hashPin(newPin), req.user.id]
    );
    await client.query("COMMIT");
    return res.json({
      success: true,
      message: "Transaction PIN changed successfully."
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("PIN change error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to change transaction PIN."
    });
  } finally {
    client.release();
  }
});

router.post("/pin/verify", authenticateToken, async (req, res) => {
  const pin = normalizePin(req.body.pin);
  if (!pin) {
    return res.status(400).json({
      success: false,
      message: "A 4-6 digit transaction PIN is required."
    });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const verification = await verifyPinWithLock(client, req.user.id, pin);
    await client.query("COMMIT");
    if (!verification.valid) {
      return res.status(403).json({
        success: false,
        message: verification.code === "PIN_LOCKED"
          ? "Transaction PIN is temporarily locked."
          : "Transaction PIN is incorrect."
      });
    }
    return res.json({
      success: true,
      message: verification.code === "PIN_NOT_SET"
        ? "No transaction PIN is currently set."
        : "Transaction PIN verified successfully.",
      pin_set: verification.code !== "PIN_NOT_SET"
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("PIN verification error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to verify transaction PIN."
    });
  } finally {
    client.release();
  }
});

module.exports = router;
