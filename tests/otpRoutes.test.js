const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const emailService = require("../src/services/email");
const { OTP_PURPOSES, hashOtp } = require("../src/services/otp");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const routesPath = require.resolve("../src/routes/auth");
const previousModules = new Map(
  [databasePath, authPath, routesPath].map((path) => [
    path,
    require.cache[path]
  ])
);
const originalJwtSecret = process.env.JWT_SECRET;
const originalEmailUser = process.env.EMAIL_USER;
const originalEmailPass = process.env.EMAIL_PASS;
const originalFetch = globalThis.fetch;
const originalSendMail = emailService.transporter.sendMail;

const userId = "11111111-1111-4111-8111-111111111111";
const email = "customer@example.com";
const otpCode = "123456";
let mode;
let loginUserExists = true;
let loginUserRole = "CUSTOMER";
let accountStatus = "ACTIVE";
let storedPinHash;
let userPasswordHash;
let activationRequestQuery;
let emailRequest;
let server;
const otpSalt = "0123456789abcdef0123456789abcdef";

function fakeQuery(sql) {
  if (sql.includes("FROM users") && sql.includes("password_hash")) {
    return {
      rows: [{
        id: userId,
        full_name: "Test Customer",
        email,
        phone: "2348031234567",
        password_hash: userPasswordHash,
        role: loginUserRole,
        status: accountStatus
      }].filter(() => loginUserExists)
    };
  }
  if (sql.includes("SELECT id, status")) {
    return {
      rows: [{ id: userId, status: "PENDING", must_set_password: false }]
    };
  }
  if (sql.includes("SELECT id, email, role, status")) {
    return {
      rows: [{
        id: userId,
        email,
        role: "CUSTOMER",
        status: accountStatus
      }]
    };
  }
  if (sql.includes("status IN ('PENDING', 'INACTIVE')")) {
    activationRequestQuery = sql;
    return { rows: [{ id: userId }] };
  }
  if (sql.includes("SELECT created_at")) return { rows: [] };
  if (sql.includes("INSERT INTO user_otps")) {
    return { rows: [{ id: "otp-row" }] };
  }
  if (sql.includes("SELECT id") && sql.includes("FROM users")) {
    return { rows: [{ id: userId }] };
  }
  if (sql.includes("SELECT id, code_hash")) {
    return {
      rows: [{
        id: "otp-row",
        code_hash: hashOtp(otpCode, otpSalt),
        code_salt: otpSalt,
        expires_at: new Date(Date.now() + 60_000),
        attempts: 0,
        used_at: null
      }]
    };
  }
  if (sql.includes("UPDATE users") && sql.includes("transaction_pin_hash")) {
    storedPinHash = true;
  }
  if (sql.includes("UPDATE users") && sql.includes("SET status = 'ACTIVE'")) {
    accountStatus = "ACTIVE";
  }
  return { rows: [] };
}

before(async () => {
  process.env.JWT_SECRET = "otp-route-jwt-test-secret";
  process.env.EMAIL_USER = "test@example.com";
  process.env.EMAIL_PASS = "test-app-password";
  emailService.transporter.sendMail = async (message) => {
    emailRequest = message;
    return { messageId: "test-message" };
  };
  userPasswordHash = await bcrypt.hash("valid-password", 4);
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: {
      query: async (sql) => fakeQuery(sql),
      connect: async () => ({
        query: async (sql) => fakeQuery(sql),
        release() {}
      })
    }
  };
  delete require.cache[authPath];
  delete require.cache[routesPath];

  const app = express();
  app.use(express.json());
  app.use("/auth", require(routesPath));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  for (const [path, cached] of previousModules) {
    if (cached) require.cache[path] = cached;
    else delete require.cache[path];
  }
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = originalJwtSecret;
  if (originalEmailUser === undefined) delete process.env.EMAIL_USER;
  else process.env.EMAIL_USER = originalEmailUser;
  if (originalEmailPass === undefined) delete process.env.EMAIL_PASS;
  else process.env.EMAIL_PASS = originalEmailPass;
  emailService.transporter.sendMail = originalSendMail;
  globalThis.fetch = originalFetch;
});

async function post(path, body) {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/auth${path}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }
  );
  return { status: response.status, body: await response.json() };
}

test("normal login does not require OTP", async () => {
  mode = "login";
  const result = await post("/login", {
    email,
    password: "valid-password"
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.ok(result.body.token);
});

test("customer activation accepts the activation-purpose OTP", async () => {
  mode = "activation";
  accountStatus = "PENDING";
  const result = await post("/activate", { email, otp: otpCode });

  assert.equal(result.status, 200);
  assert.match(result.body.message, /activated/);
  assert.equal(accountStatus, "ACTIVE");

  const login = await post("/login", { email, password: "valid-password" });
  assert.equal(login.status, 200);
  assert.equal(login.body.success, true);
});

test("activation OTP requests use email without requiring a phone number", async () => {
  accountStatus = "PENDING";
  const result = await post("/activation/request", { email });

  assert.equal(result.status, 202);
  assert.doesNotMatch(activationRequestQuery, /phone IS NOT NULL/);
  assert.equal(emailRequest.to, email);
});

test("forgot PIN OTP changes only the transaction PIN", async () => {
  mode = "forgot-pin";
  storedPinHash = false;
  const result = await post("/pin/forgot/verify", {
    email,
    otp: otpCode,
    new_pin: "4821"
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(storedPinHash, true);
});
