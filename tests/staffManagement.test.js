const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const {
  canRecruit,
  isHigherRole,
  isCircularRelation
} = require("../src/services/staffPolicy");
const { requireStaff } = require("../src/middleware/staffAuthorization");

process.env.JWT_SECRET = "staff-test-secret";

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");

let authenticateToken;
let fakeUser;

before(() => {
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: {
      query: async (_sql, params) => {
        if (!fakeUser) {
          return { rows: [] };
        }
        if (params?.[0] === fakeUser.id) {
          return { rows: [fakeUser] };
        }
        return { rows: [] };
      }
    }
  };
  delete require.cache[authPath];
  authenticateToken = require(authPath);
});

after(() => {
  delete require.cache[databasePath];
  delete require.cache[authPath];
});

function responseStub() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test("CEO can recruit all permitted staff roles", () => {
  assert.equal(canRecruit("CEO", "ADMIN"), true);
  assert.equal(canRecruit("CEO", "STATE_MANAGER"), true);
  assert.equal(canRecruit("CEO", "TEAM_LEADER"), true);
  assert.equal(canRecruit("CEO", "AGENT"), true);
  assert.equal(canRecruit("CEO", "CEO"), false);
});

test("ADMIN can recruit state managers, team leaders and agents", () => {
  assert.equal(canRecruit("ADMIN", "STATE_MANAGER"), true);
  assert.equal(canRecruit("ADMIN", "TEAM_LEADER"), true);
  assert.equal(canRecruit("ADMIN", "AGENT"), true);
  assert.equal(canRecruit("ADMIN", "CEO"), false);
  assert.equal(canRecruit("ADMIN", "ADMIN"), false);
});

test("STATE_MANAGER recruits only team leaders and agents", () => {
  assert.equal(canRecruit("STATE_MANAGER", "TEAM_LEADER"), true);
  assert.equal(canRecruit("STATE_MANAGER", "AGENT"), true);
  assert.equal(canRecruit("STATE_MANAGER", "ADMIN"), false);
  assert.equal(canRecruit("STATE_MANAGER", "STATE_MANAGER"), false);
});

test("TEAM_LEADER recruits only agents", () => {
  assert.equal(canRecruit("TEAM_LEADER", "AGENT"), true);
  assert.equal(canRecruit("TEAM_LEADER", "TEAM_LEADER"), false);
  assert.equal(canRecruit("TEAM_LEADER", "STATE_MANAGER"), false);
});

test("AGENT and CUSTOMER cannot recruit anyone", () => {
  assert.equal(canRecruit("AGENT", "AGENT"), false);
  assert.equal(canRecruit("CUSTOMER", "AGENT"), false);
  assert.equal(canRecruit("CUSTOMER", "CUSTOMER"), false);
});

test("higher-role and self-promotion assignments are denied", () => {
  assert.equal(isHigherRole("CEO", "ADMIN"), true);
  assert.equal(isHigherRole("ADMIN", "STATE_MANAGER"), true);
  assert.equal(isHigherRole("AGENT", "AGENT"), false);
});

test("circular hierarchy relationships are detected", () => {
  assert.equal(isCircularRelation("staff-1", "staff-1", []), true);
  assert.equal(
    isCircularRelation("staff-1", "staff-2", ["staff-3", "staff-1"]),
    true
  );
  assert.equal(
    isCircularRelation("staff-1", "staff-2", ["staff-3"]),
    false
  );
});

test("staff authorization denies customers and accepts staff roles", () => {
  const customerRes = responseStub();
  let nextCalled = false;
  requireStaff({ user: { role: "CUSTOMER" } }, customerRes, () => {
    nextCalled = true;
  });
  assert.equal(customerRes.statusCode, 403);
  assert.equal(nextCalled, false);

  const staffRes = responseStub();
  requireStaff({ user: { role: "TEAM_LEADER" } }, staffRes, () => {
    nextCalled = true;
  });
  assert.equal(staffRes.statusCode, 200);
  assert.equal(nextCalled, true);
});

test("JWT authentication reads role and status from the database", async () => {
  fakeUser = {
    id: "11111111-1111-1111-1111-111111111111",
    full_name: "Test Agent",
    email: "agent@example.com",
    phone: null,
    role: "AGENT",
    status: "ACTIVE"
  };

  const token = jwt.sign(
    { id: fakeUser.id, role: "CEO" },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );

  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = responseStub();
  let nextCalled = false;

  await authenticateToken(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(req.user.role, "AGENT");
});

test("suspended staff are denied authentication", async () => {
  fakeUser = {
    id: "22222222-2222-2222-2222-222222222222",
    full_name: "Suspended Agent",
    email: "suspended@example.com",
    phone: null,
    role: "AGENT",
    status: "SUSPENDED"
  };

  const token = jwt.sign(
    { id: fakeUser.id, role: "AGENT" },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );
  const req = { headers: { authorization: `Bearer ${token}` } };
  const res = responseStub();
  let nextCalled = false;

  await authenticateToken(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 403);
});
