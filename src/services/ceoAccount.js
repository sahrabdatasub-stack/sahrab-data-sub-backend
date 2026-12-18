const bcrypt = require("bcryptjs");
const { CEO_EMAIL, CEO_NAME, CEO_STATE } = require("../config/ceo");

async function seedCeo(pool, password) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query(
      `SELECT id, full_name, email, role, status, operating_state
       FROM users
       WHERE LOWER(email) = $1
       FOR UPDATE`,
      [CEO_EMAIL]
    );

    if (existing.rows.length) {
      const current = existing.rows[0];
      if (current.role !== "CEO") {
        throw new Error("CEO_EMAIL_ALREADY_IN_USE");
      }

      await client.query("COMMIT");
      return {
        created: false,
        user: { ...current, level: 1 }
      };
    }

    if (typeof password !== "string" || password.length < 8) {
      throw new Error("CEO_INITIAL_PASSWORD must contain at least 8 characters.");
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const result = await client.query(
      `INSERT INTO users
       (full_name, email, password_hash, role, status, operating_state)
       VALUES ($1, $2, $3, 'CEO', 'ACTIVE', $4)
       RETURNING id, full_name, email, role, status, operating_state`,
      [CEO_NAME, CEO_EMAIL, passwordHash, CEO_STATE]
    );

    await client.query("COMMIT");
    return {
      created: true,
      user: { ...result.rows[0], level: 1 }
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { seedCeo };
