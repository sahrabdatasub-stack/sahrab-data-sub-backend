const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const bcrypt = require("bcryptjs");
const { OTP_PURPOSES } = require("../src/services/termiiOtp");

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
const originalTermiiApiKey = process.env.TERMII_API_KEY;
const originalFetch = globalThis.fetch;

const userId = "11111111-1111-4111-8111-111111111111";
const email = "customer@example.com";
const otpCode = "123456";
let mode;
let loginUserExists = true;
let loginUserRole = "CUSTOMER";
let storedPinHash;
let userPasswordHash;
let server;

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
        status: "ACTIVE"
      }].filter(() => loginUserExists)
    };
  }
  if (sql.includes("SELECT id, status")) {
    return { rows: [{ id: userId, status: "PENDING" }] };
  }
  if (sql.includes("SELECT id") && sql.includes("FROM users")) {
    return { rows: [{ id: userId }] };
  }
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
  if (sql.includes("UPDATE users") && sql.includes("transaction_pin_hash")) {
    storedPinHash = true;
  }
  return { rows: [] };
}

before(async () => {
  process.env.JWT_SECRET = "otp-route-jwt-test-secret";
  process.env.TERMII_API_KEY = "otp-route-termii-test-key";
  globalThis.fetch = (input, options) => {
    if (String(input).includes("/api/sms/otp/verify")) {
      const body = JSON.parse(options.body);
      return Promise.resolve({
        ok: true,
        json: async () => ({
          pinId: body.pin_id,
          verified: body.pin === otpCode ? "True" : "False"
        })
      });
    }
    return originalFetch(input, options);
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
  if (originalTermiiApiKey === undefined) delete process.env.TERMII_API_KEY;
  else process.env.TERMII_API_KEY = originalTermiiApiKey;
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
  loginUserRole = "CUSTOMER";
  const result = await post("/login", {
    email,
    password: "valid-password"
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.ok(result.body.token);
});

test("CEO login returns a token and CEO user role", async () => {
  loginUserRole = "CEO";
  const result = await post("/login", {
    email,
    password: "valid-password"
  });
  loginUserRole = "CUSTOMER";

  assert.equal(result.status, 200);
  assert.ok(result.body.token);
  assert.equal(result.body.user.role, "CEO");
});

test("login rejects an incorrect password with 401", async () => {
  const result = await post("/login", {
    email,
    password: "wrong-password"
  });

  assert.equal(result.status, 401);
});

test("login rejects an unknown user with 401", async () => {
  loginUserExists = false;
  const result = await post("/login", {
    email,
    password: "valid-password"
  });
  loginUserExists = true;

  assert.equal(result.status, 401);
});

test("login rejects a missing request body with 400", async () => {
  const result = await post("/login");

  assert.equal(result.status, 400);
  assert.equal(result.body.message, "Email and password are required.");
});

test("customer activation accepts the activation-purpose OTP", async () => {
  mode = "activation";
  const result = await post("/activate", { email, otp: otpCode });

  assert.equal(result.status, 200);
  assert.match(result.body.message, /activated/);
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
