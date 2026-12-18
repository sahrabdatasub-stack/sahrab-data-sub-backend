const { test } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { seedCeo } = require("../src/services/ceoAccount");
const { CEO_EMAIL, CEO_NAME } = require("../src/config/ceo");

function fakePool(existingUser) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id")) {
        return {
          rows: existingUser ? [existingUser] : []
        };
      }
      if (sql.includes("RETURNING")) {
        return {
          rows: [{
            id: "new-ceo-id",
            full_name: CEO_NAME,
            email: CEO_EMAIL,
            role: "CEO",
            status: "ACTIVE",
            operating_state: "Abuja"
          }]
        };
      }
      return { rows: [] };
    },
    release() {}
  };
  return {
    calls,
    pool: { connect: async () => client }
  };
}

test("CEO seed creates an account with a bcrypt password hash", async () => {
  const { calls, pool } = fakePool(null);
  const result = await seedCeo(pool, "temporary-seed-password");
  const insert = calls.find(({ sql }) => sql.includes("INSERT INTO users"));

  assert.equal(result.created, true);
  assert.equal(insert.params[0], CEO_NAME);
  assert.equal(insert.params[1], CEO_EMAIL);
  assert.equal(await bcrypt.compare("temporary-seed-password", insert.params[2]), true);
  assert.equal(calls.some(({ sql }) => sql === "COMMIT"), true);
});

test("CEO seed leaves an existing CEO account and password unchanged", async () => {
  const existing = {
    id: "existing-ceo-id",
    full_name: CEO_NAME,
    email: CEO_EMAIL,
    role: "CEO",
    status: "ACTIVE",
    operating_state: "Abuja"
  };
  const { calls, pool } = fakePool(existing);
  const result = await seedCeo(pool);

  assert.equal(result.created, false);
  assert.equal(result.user.id, "existing-ceo-id");
  assert.equal(calls.some(({ sql }) => sql.includes("UPDATE users")), false);
  assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO users")), false);
  assert.equal(calls.some(({ sql }) => sql === "COMMIT"), true);
});

test("CEO seed refuses to promote a non-CEO account at the CEO email", async () => {
  const { calls, pool } = fakePool({
    id: "existing-user-id",
    role: "CUSTOMER"
  });

  await assert.rejects(seedCeo(pool), /CEO_EMAIL_ALREADY_IN_USE/);
  assert.equal(calls.some(({ sql }) => sql.includes("UPDATE users")), false);
  assert.equal(calls.some(({ sql }) => sql === "ROLLBACK"), true);
});
