const bcrypt = require("bcryptjs");

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCK_MS = 15 * 60 * 1000;

function normalizePin(value) {
  const pin = String(value ?? "").trim();
  return /^\d{4,6}$/.test(pin) ? pin : null;
}

async function hashPin(pin) {
  const normalized = normalizePin(pin);
  if (!normalized) {
    throw new Error("INVALID_TRANSACTION_PIN");
  }
  return bcrypt.hash(normalized, 12);
}

async function verifyPinWithLock(client, userId, pin, { required = false } = {}) {
  const normalized = normalizePin(pin);
  if (!normalized) {
    return { valid: false, code: "INVALID_PIN_FORMAT" };
  }

  const result = await client.query(
    `SELECT transaction_pin_hash, pin_failed_attempts, pin_locked_until
     FROM users
     WHERE id=$1
     FOR UPDATE`,
    [userId]
  );

  if (result.rows.length === 0) {
    return { valid: false, code: "USER_NOT_FOUND" };
  }

  const security = result.rows[0];
  if (!security.transaction_pin_hash) {
    return {
      valid: !required,
      code: "PIN_NOT_SET"
    };
  }

  if (security.pin_locked_until &&
      new Date(security.pin_locked_until).getTime() > Date.now()) {
    return { valid: false, code: "PIN_LOCKED" };
  }

  const valid = await bcrypt.compare(normalized, security.transaction_pin_hash);
  if (!valid) {
    const attempts = Number(security.pin_failed_attempts || 0) + 1;
    const lockedUntil = attempts >= PIN_MAX_ATTEMPTS
      ? new Date(Date.now() + PIN_LOCK_MS)
      : null;

    await client.query(
      `UPDATE users
       SET pin_failed_attempts=$1,
           pin_locked_until=$2,
           updated_at=NOW()
       WHERE id=$3`,
      [attempts, lockedUntil, userId]
    );

    return {
      valid: false,
      code: lockedUntil ? "PIN_LOCKED" : "INVALID_PIN"
    };
  }

  await client.query(
    `UPDATE users
     SET pin_failed_attempts=0,
         pin_locked_until=NULL,
         updated_at=NOW()
     WHERE id=$1`,
    [userId]
  );

  return { valid: true, code: "VALID" };
}

module.exports = {
  PIN_MAX_ATTEMPTS,
  PIN_LOCK_MS,
  normalizePin,
  hashPin,
  verifyPinWithLock
};
