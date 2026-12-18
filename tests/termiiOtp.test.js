const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  OTP_PURPOSES,
  OtpError,
  normalizeNigerianPhone,
  storeOtp,
  verifyOtpWithClient,
  sendTermiiOtp
} = require("../src/services/termiiOtp");

function restoreEnvironment(t, names) {
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]])
  );
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("Nigerian phone formats normalize for Termii", () => {
  assert.equal(normalizeNigerianPhone("08031234567"), "2348031234567");
  assert.equal(normalizeNigerianPhone("+2348031234567"), "2348031234567");
  assert.equal(normalizeNigerianPhone("invalid"), null);
});

test("Termii Token API generates and sends activation OTPs", async (t) => {
  restoreEnvironment(t, ["TERMII_API_KEY", "TERMII_SENDER_ID"]);
  process.env.TERMII_API_KEY = "test-termii-key";
  process.env.TERMII_SENDER_ID = "SAHRAB";
  let request;

  const pinId = await sendTermiiOtp(
    "08031234567",
    OTP_PURPOSES.CUSTOMER_ACTIVATION,
    async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        json: async () => ({ pinId: "termii-pin-id", status: "200" })
      };
    }
  );

  assert.equal(request.url, "https://api.ng.termii.com/api/sms/otp/send");
  assert.equal(pinId, "termii-pin-id");
  const body = JSON.parse(request.options.body);
  assert.equal(body.to, "2348031234567");
  assert.equal(body.from, "SAHRAB");
  assert.equal(body.pin_type, "NUMERIC");
  assert.equal(body.pin_length, 6);
  assert.equal(body.pin_attempts, 3);
  assert.equal(body.pin_time_to_live, 5);
  assert.match(body.message_text, /< 123456 >/);
  assert.equal(Object.hasOwn(body, "pin"), false);
});

test("missing Termii configuration fails without making a provider request", async (t) => {
  restoreEnvironment(t, ["TERMII_API_KEY"]);
  delete process.env.TERMII_API_KEY;
  await assert.rejects(
    sendTermiiOtp(
      "08031234567",
      OTP_PURPOSES.FORGOT_PIN,
      async () => {
        throw new Error("fetch should not be called");
      }
    ),
    (error) => error instanceof OtpError &&
      error.status === 503 &&
      error.code === "OTP_DELIVERY_UNAVAILABLE"
  );
});

test("OTP records store Termii references and expire after five minutes", async () => {
  let inserted;
  const client = {
    async query(sql, params) {
      if (sql.includes("SELECT created_at")) return { rows: [] };
      if (sql.includes("INSERT INTO user_otps")) {
        inserted = params;
        return { rows: [{ id: "otp-row" }] };
      }
      return { rows: [] };
    }
  };
  const id = await storeOtp(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.CUSTOMER_ACTIVATION
  );

  assert.equal(id, "otp-row");
  assert.deepEqual(inserted, [
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.CUSTOMER_ACTIVATION,
    5
  ]);
});

test("Termii verification controls local OTP consumption and attempts", async () => {
  const updates = [];
  const client = {
    async query(sql, params) {
      if (sql.includes("SELECT id, provider_pin_id")) {
        return {
          rows: [{
            id: "otp-row",
            provider_pin_id: "termii-pin-id",
            expires_at: new Date(Date.now() + 60_000),
            attempts: 0,
            used_at: null
          }]
        };
      }
      updates.push({ sql, params });
      return { rows: [] };
    }
  };

  const invalid = await verifyOtpWithClient(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.FORGOT_PIN,
    "123457",
    async (_pinId, pin) => pin === "123456"
  );
  assert.equal(invalid.valid, false);
  assert.equal(updates[0].params[0], 1);

  const valid = await verifyOtpWithClient(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.FORGOT_PIN,
    "123456",
    async (_pinId, pin) => pin === "123456"
  );
  assert.equal(valid.valid, true);
  assert.equal(updates.at(-1).params[0], "otp-row");
});

test("the third incorrect Termii token attempt consumes the local record", async () => {
  let updateParams;
  const client = {
    async query(sql, params) {
      if (sql.includes("SELECT id, provider_pin_id")) {
        return {
          rows: [{
            id: "otp-row",
            provider_pin_id: "termii-pin-id",
            expires_at: new Date(Date.now() + 60_000),
            attempts: 2,
            used_at: null
          }]
        };
      }
      updateParams = params;
      return { rows: [] };
    }
  };

  const result = await verifyOtpWithClient(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.FORGOT_PIN,
    "123457",
    async () => false
  );
  assert.equal(result.code, "OTP_ATTEMPTS_EXCEEDED");
  assert.equal(updateParams[0], 3);
  assert.equal(updateParams[1], 3);
});
