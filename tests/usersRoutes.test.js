const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");
const emailService = require("../src/services/email");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const usersPath = require.resolve("../src/routes/users");
const previousModules = new Map(
  [databasePath, authPath, usersPath].map((path) => [
    path,
    require.cache[path]
  ])
);
const originalJwtSecret = process.env.JWT_SECRET;
const originalEmailUser = process.env.EMAIL_USER;
const originalEmailPass = process.env.EMAIL_PASS;
const originalFetch = globalThis.fetch;
const originalSendMail = emailService.transporter.sendMail;

const actorId = "11111111-1111-4111-8111-111111111111";
const customerId = "22222222-2222-4222-8222-222222222222";
const actor = {
  id: actorId,
  full_name: "Test Agent",
  email: "agent@example.com",
  phone: null,
  role: "AGENT",
  status: "ACTIVE",
  operating_state: "Lagos"
};
const createdCustomer = {
  id: customerId,
  full_name: "New Customer",
  email: "new@example.com",
  phone: "2348031234567",
  role: "CUSTOMER",
  status: "INACTIVE",
  recruited_by: actorId,
  operating_state: "Lagos",
  created_at: new Date()
};
let appServer;
let capturedQueries;
let emailRequest;

function fakeQuery(sql, params = []) {
  capturedQueries.push({ sql, params });
  if (sql.includes("SELECT id, full_name, email, phone, role, status")) {
    return { rows: [actor] };
  }
  if (sql.includes("SELECT role, status, operating_state")) {
    return { rows: [actor] };
  }
  if (sql.includes("SELECT id FROM users")) return { rows: [] };
  if (sql.includes("INSERT INTO users")) {
    return { rows: [createdCustomer] };
  }
  if (sql.includes("SELECT id, email, role, status")) {
    return {
      rows: [{
        id: customerId,
        email: "new@example.com",
        role: "CUSTOMER",
        status: "INACTIVE"
      }]
    };
  }
  if (sql.includes("INSERT INTO user_otps")) {
    return { rows: [{ id: "otp-row" }] };
  }
  if (sql.includes("INSERT INTO notifications")) {
    return { rows: [{ id: "notification-id" }] };
  }
  return { rows: [] };
}

before(async () => {
  process.env.JWT_SECRET = "users-route-test-secret";
  process.env.EMAIL_USER = "test@example.com";
  process.env.EMAIL_PASS = "test-app-password";
  emailService.transporter.sendMail = async (message) => {
    emailRequest = message;
    return { messageId: "test-message" };
  };
  capturedQueries = [];
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: {
      query: async (sql, params) => fakeQuery(sql, params),
      connect: async () => ({
        query: async (sql, params) => fakeQuery(sql, params),
        release() {}
      })
    }
  };
  delete require.cache[authPath];
  delete require.cache[usersPath];

  const app = express();
  app.use(express.json());
  app.use("/users", require(usersPath));
  appServer = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
});

after(async () => {
  await new Promise((resolve) => appServer.close(resolve));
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

test("staff create-customer creates an inactive child and emails an OTP", async () => {
  const token = jwt.sign({ id: actorId, role: "AGENT" }, process.env.JWT_SECRET);
  const response = await fetch(
    `http://127.0.0.1:${appServer.address().port}/users/create-customer`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        name: "New Customer",
        phone: "08031234567",
        email: "new@example.com"
      })
    }
  );
  const body = await response.json();

  assert.equal(response.status, 201);
  assert.equal(body.user.status, "INACTIVE");
  assert.equal(body.user.recruited_by, actorId);
  assert.equal(body.user.operating_state, "Lagos");
  assert.equal(emailRequest.to, "new@example.com");
  assert.equal(emailRequest.subject, "Sahrab OTP Code");
  assert.match(emailRequest.html, /Your Sahrab OTP is: \d{6}/);
  assert.equal(
    capturedQueries.some(({ sql }) =>
      sql.includes("must_set_password") && sql.includes("'INACTIVE'")
    ),
    true
  );
  assert.equal(
    capturedQueries.some(({ sql }) => sql.includes("INSERT INTO notifications")),
    true
  );
});
