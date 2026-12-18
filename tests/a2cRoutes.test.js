const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const twofastPath = require.resolve("../src/services/twofast");
const notificationsPath = require.resolve("../src/services/notifications");
const routePath = require.resolve("../src/routes/a2c");
const previousModules = new Map(
  [databasePath, authPath, twofastPath, notificationsPath, routePath].map(
    (path) => [path, require.cache[path]]
  )
);
const originalJwtSecret = process.env.JWT_SECRET;

const userId = "11111111-1111-4111-8111-111111111111";
const otherUserId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
let requestRow;
let server;
let statusChecks;
let notifications;
let queries;

function fakeQuery(sql, params = []) {
  queries.push(sql);
  if (sql.includes("FROM users WHERE id = $1")) {
    return {
      rows: [{
        id: params[0],
        full_name: "Test User",
        email: "test@example.com",
        phone: "08030000000",
        role: "CUSTOMER",
        status: "ACTIVE"
      }]
    };
  }
  if (sql.includes("FROM a2c_requests") && sql.includes("idempotency_key")) {
    return { rows: [] };
  }
  if (sql.includes("INSERT INTO a2c_requests")) {
    requestRow = {
      id: requestId,
      user_id: params[0],
      network: params[2],
      phone_number: params[3],
      provider_reference: null,
      status: "PENDING"
    };
    return { rows: [{ id: requestId, status: "PENDING" }] };
  }
  if (sql.includes("SET provider_reference")) {
    requestRow.provider_reference = params[0];
    return { rows: [] };
  }
  if (sql.includes("FROM a2c_requests") && sql.includes("WHERE id = $1")) {
    return requestRow?.id === params[0] &&
      requestRow.user_id === params[1]
      ? { rows: [{ ...requestRow }] }
      : { rows: [] };
  }
  if (sql.includes("SET status = $1")) {
    if (requestRow?.id === params[1] && requestRow.status === "PENDING") {
      requestRow.status = params[0];
      return { rows: [{ id: requestRow.id }] };
    }
    return { rows: [] };
  }
  return { rows: [] };
}

before(async () => {
  process.env.JWT_SECRET = "a2c-route-test-secret";
  requestRow = null;
  statusChecks = 0;
  notifications = [];
  queries = [];

  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: { query: async (sql, params) => fakeQuery(sql, params) }
  };
  delete require.cache[authPath];
  require.cache[twofastPath] = {
    id: twofastPath,
    filename: twofastPath,
    loaded: true,
    exports: {
      TwoFastError: class TwoFastError extends Error {},
      submitA2C: async (payload) => {
        assert.deepEqual(payload, {
          network: 1,
          step: 1,
          phone_number: "08030000000"
        });
        return { identifier: "2fast-reference" };
      },
      checkA2CStatus: async (reference) => {
        statusChecks += 1;
        assert.equal(reference, "2fast-reference");
        return { data: { status: "paid" } };
      }
    }
  };
  require.cache[notificationsPath] = {
    id: notificationsPath,
    filename: notificationsPath,
    loaded: true,
    exports: {
      dispatchNotification: (...args) => notifications.push(args),
      dispatchDashboardUpdate() {}
    }
  };
  delete require.cache[routePath];

  const app = express();
  app.use(express.json());
  app.use("/a2c", require(routePath));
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
});

async function send(path, { user = userId, method = "GET", body, headers = {} } = {}) {
  const token = jwt.sign({ id: user, role: "CUSTOMER" }, process.env.JWT_SECRET);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/a2c${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  return { status: response.status, body: await response.json() };
}

test("A2C submission is idempotent and status tracking notifies once without wallet credit", async () => {
  const submission = await send("/submit", {
    method: "POST",
    body: { network: 1, phone_number: "08030000000" },
    headers: { "Idempotency-Key": "a2c-request-1" }
  });
  assert.equal(submission.status, 202);
  assert.equal(submission.body.request_id, requestId);

  const status = await send(`/${requestId}/status`);
  assert.equal(status.status, 200);
  assert.equal(status.body.status, "SUCCESSFUL");
  assert.equal(statusChecks, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][1], userId);
  assert.equal(notifications[0][5].type, "A2C_PAID");

  const repeatedStatus = await send(`/${requestId}/status`);
  assert.equal(repeatedStatus.body.status, "SUCCESSFUL");
  assert.equal(statusChecks, 1);
  assert.equal(notifications.length, 1);
  assert.equal(queries.some((sql) => sql.includes("UPDATE wallets")), false);
});

test("A2C status cannot be read by another user", async () => {
  const result = await send(`/${requestId}/status`, { user: otherUserId });
  assert.equal(result.status, 404);
});
