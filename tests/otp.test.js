const { test } = require("node:test");
const assert = require("node:assert/strict");

const originalEmailUser = process.env.EMAIL_USER;
const originalEmailPass = process.env.EMAIL_PASS;
process.env.EMAIL_USER = "test@example.com";
process.env.EMAIL_PASS = "test-app-password";

const emailService = require("../src/services/email");
const {
  OTP_PURPOSES,
  hashOtp,
  storeOtp,
  verifyOtpWithClient,
  createAndSendOtp
} = require("../src/services/otp");
const { normalizeNigerianPhone } = require("../src/services/phone");

test.after(() => {
  if (originalEmailUser === undefined) delete process.env.EMAIL_USER;
  else process.env.EMAIL_USER = originalEmailUser;
  if (originalEmailPass === undefined) delete process.env.EMAIL_PASS;
  else process.env.EMAIL_PASS = originalEmailPass;
});

test("Nigerian phone formats normalize", () => {
  assert.equal(normalizeNigerianPhone("08031234567"), "2348031234567");
  assert.equal(normalizeNigerianPhone("+2348031234567"), "2348031234567");
  assert.equal(normalizeNigerianPhone("invalid"), null);
});

test("Gmail transporter sends the OTP using the configured email account", async (t) => {
  const originalSendMail = emailService.transporter.sendMail;
  let message;
  emailService.transporter.sendMail = async (value) => {
    message = value;
    return { messageId: "test-message" };
  };
  t.after(() => {
    emailService.transporter.sendMail = originalSendMail;
  });

  await emailService.sendOTPEmail("customer@example.com", "123456");

  assert.equal(emailService.transporter.options.service, "gmail");
  assert.equal(emailService.transporter.options.auth.user, "test@example.com");
  assert.equal(emailService.transporter.options.auth.pass, "test-app-password");
  assert.equal(message.to, "customer@example.com");
  assert.equal(message.from, '"Sahrab Data Sub" <test@example.com>');
  assert.match(message.text, /123456/);
  assert.match(message.text, /5 minutes/);
});

test("OTP records store salted hashes and expire after five minutes", async () => {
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
  const code = "123456";
  const salt = "0123456789abcdef0123456789abcdef";
  const id = await storeOtp(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.CUSTOMER_ACTIVATION,
    code,
    salt
  );

  assert.equal(id, "otp-row");
  assert.deepEqual(inserted, [
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.CUSTOMER_ACTIVATION,
    hashOtp(code, salt),
    salt,
    5
  ]);
  assert.notEqual(inserted[2], code);
});

test("OTP creation emails the selected user's six-digit code", async (t) => {
  const originalSendMail = emailService.transporter.sendMail;
  let message;
  emailService.transporter.sendMail = async (value) => {
    message = value;
    return { messageId: "test-message" };
  };
  t.after(() => {
    emailService.transporter.sendMail = originalSendMail;
  });

  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.includes("SELECT id, email, role, status")) {
            return {
              rows: [{
                id: "11111111-1111-1111-1111-111111111111",
                email: "customer@example.com",
                role: "CUSTOMER",
                status: "PENDING"
              }]
            };
          }
          if (sql.includes("SELECT created_at")) return { rows: [] };
          if (sql.includes("INSERT INTO user_otps")) {
            return { rows: [{ id: "otp-row" }] };
          }
          return { rows: [] };
        },
        release() {}
      };
    },
    async query() {
      return { rows: [] };
    }
  };

  await createAndSendOtp(
    pool,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.CUSTOMER_ACTIVATION
  );

  assert.equal(message.to, "customer@example.com");
  assert.match(message.text, /OTP is: \d{6}/);
});

test("email OTP verification tracks attempts and consumes a valid code", async () => {
  const updates = [];
  const codeSalt = "0123456789abcdef0123456789abcdef";
  const client = {
    async query(sql, params) {
      if (sql.includes("SELECT id, code_hash")) {
        return {
          rows: [{
            id: "otp-row",
            code_hash: hashOtp("123456", codeSalt),
            code_salt: codeSalt,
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
    "123457"
  );
  assert.equal(invalid.valid, false);
  assert.equal(updates[0].params[0], 1);

  const valid = await verifyOtpWithClient(
    client,
    "11111111-1111-1111-1111-111111111111",
    OTP_PURPOSES.FORGOT_PIN,
    "123456"
  );
  assert.equal(valid.valid, true);
  assert.equal(updates.at(-1).params[0], "otp-row");
});
