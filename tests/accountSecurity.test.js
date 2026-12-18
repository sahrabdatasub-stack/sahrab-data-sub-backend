const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizePin,
  hashPin,
  verifyPinWithLock
} = require("../src/services/accountSecurity");

test("transaction PIN accepts only 4-6 digits", () => {
  assert.equal(normalizePin("1234"), "1234");
  assert.equal(normalizePin("123456"), "123456");
  assert.equal(normalizePin("123"), null);
  assert.equal(normalizePin("12ab"), null);
});

test("transaction PIN is hashed and never stored in plain text", async () => {
  const hash = await hashPin("4821");
  assert.notEqual(hash, "4821");
  assert.match(hash, /^\$2[aby]\$/);
});

test("PIN verification handles users who have not set a PIN", async () => {
  const client = {
    async query(sql) {
      if (sql.includes("FOR UPDATE")) {
        return {
          rows: [{
            transaction_pin_hash: null,
            pin_failed_attempts: 0,
            pin_locked_until: null
          }]
        };
      }
      throw new Error("unexpected query");
    }
  };

  const result = await verifyPinWithLock(client, "11111111-1111-1111-1111-111111111111", "1234");
  assert.equal(result.valid, true);
  assert.equal(result.code, "PIN_NOT_SET");
});

test("required PIN verification rejects users who have not set a PIN", async () => {
  const client = {
    async query(sql) {
      if (sql.includes("FOR UPDATE")) {
        return {
          rows: [{
            transaction_pin_hash: null,
            pin_failed_attempts: 0,
            pin_locked_until: null
          }]
        };
      }
      throw new Error("unexpected query");
    }
  };

  const result = await verifyPinWithLock(
    client,
    "11111111-1111-1111-1111-111111111111",
    "1234",
    { required: true }
  );
  assert.equal(result.valid, false);
  assert.equal(result.code, "PIN_NOT_SET");
});
