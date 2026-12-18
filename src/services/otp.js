const {
  OtpError,
  getTermiiApiKey,
  normalizeNigerianPhone,
  sendTermiiOtp,
  verifyTermiiOtp
} = require("./termii");

const OTP_TTL_MINUTES = 5;
const OTP_MAX_ATTEMPTS = 3;
const OTP_RESEND_COOLDOWN_MS = 60_000;
const OTP_PURPOSES = Object.freeze({
  CUSTOMER_ACTIVATION: "CUSTOMER_ACTIVATION",
  FORGOT_PIN: "FORGOT_PIN"
});

async function storeOtp(client, userId, purpose) {
  const previous = await client.query(
    `SELECT created_at
     FROM user_otps
     WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId, purpose]
  );
  if (
    previous.rows.length &&
    Date.now() - new Date(previous.rows[0].created_at).getTime() <
      OTP_RESEND_COOLDOWN_MS
  ) {
    throw new OtpError(
      "Please wait before requesting another code.",
      429,
      "OTP_RATE_LIMITED"
    );
  }

  await client.query(
    `UPDATE user_otps
     SET used_at = NOW()
     WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [userId, purpose]
  );
  const inserted = await client.query(
    `INSERT INTO user_otps (user_id, purpose, expires_at)
     VALUES ($1, $2, NOW() + ($3 * INTERVAL '1 minute'))
     RETURNING id`,
    [userId, purpose, OTP_TTL_MINUTES]
  );
  return inserted.rows[0].id;
}

async function verifyOtpWithClient(
  client,
  userId,
  purpose,
  code,
  verifyImpl = verifyTermiiOtp
) {
  const result = await client.query(
    `SELECT id, provider_pin_id, expires_at, attempts, used_at
     FROM user_otps
     WHERE user_id = $1 AND purpose = $2
     ORDER BY created_at DESC
     LIMIT 1
     FOR UPDATE`,
    [userId, purpose]
  );

  if (!result.rows.length) {
    return { valid: false, code: "OTP_INVALID" };
  }

  const otp = result.rows[0];
  if (otp.used_at || Number(otp.attempts) >= OTP_MAX_ATTEMPTS) {
    return { valid: false, code: "OTP_INVALID" };
  }
  if (new Date(otp.expires_at).getTime() <= Date.now()) {
    await client.query(
      "UPDATE user_otps SET used_at = NOW() WHERE id = $1",
      [otp.id]
    );
    return { valid: false, code: "OTP_EXPIRED" };
  }

  const valid = otp.provider_pin_id
    ? await verifyImpl(otp.provider_pin_id, code)
    : false;
  if (!valid) {
    const attempts = Number(otp.attempts) + 1;
    await client.query(
      `UPDATE user_otps
       SET attempts = $1,
           used_at = CASE WHEN $1 >= $2 THEN NOW() ELSE used_at END
       WHERE id = $3`,
      [attempts, OTP_MAX_ATTEMPTS, otp.id]
    );
    return {
      valid: false,
      code: attempts >= OTP_MAX_ATTEMPTS
        ? "OTP_ATTEMPTS_EXCEEDED"
        : "OTP_INVALID"
    };
  }

  await client.query(
    "UPDATE user_otps SET used_at = NOW() WHERE id = $1",
    [otp.id]
  );
  return { valid: true, code: "OTP_VALID" };
}

async function createAndSendOtp(pool, userId, purpose) {
  getTermiiApiKey();
  const client = await pool.connect();
  let user;
  let otpId;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, phone, role, status
       FROM users
       WHERE id = $1
       FOR UPDATE`,
      [userId]
    );
    user = result.rows[0];
    if (!user || user.role !== "CUSTOMER") {
      throw new OtpError("OTP request is not available.", 404, "OTP_USER_NOT_FOUND");
    }
    if (
      purpose === OTP_PURPOSES.CUSTOMER_ACTIVATION &&
      !["PENDING", "INACTIVE"].includes(user.status)
    ) {
      throw new OtpError("Account does not require activation.", 409, "OTP_NOT_REQUIRED");
    }
    if (purpose === OTP_PURPOSES.FORGOT_PIN && user.status !== "ACTIVE") {
      throw new OtpError("OTP request is not available.", 404, "OTP_USER_NOT_FOUND");
    }
    if (!normalizeNigerianPhone(user.phone)) {
      throw new OtpError("A valid Nigerian phone number is required.", 400, "INVALID_PHONE");
    }

    otpId = await storeOtp(client, user.id, purpose);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  try {
    const pinId = await sendTermiiOtp(user.phone, purpose);
    await pool.query(
      `UPDATE user_otps
       SET provider_pin_id = $1
       WHERE id = $2 AND used_at IS NULL`,
      [pinId, otpId]
    );
  } catch (error) {
    await pool.query(
      "UPDATE user_otps SET used_at = NOW() WHERE id = $1 AND used_at IS NULL",
      [otpId]
    );
    throw error;
  }
}

module.exports = {
  OTP_TTL_MINUTES,
  OTP_MAX_ATTEMPTS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_PURPOSES,
  OtpError,
  normalizeNigerianPhone,
  storeOtp,
  verifyOtpWithClient,
  sendTermiiOtp,
  createAndSendOtp
};
