const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const ceoPath = require.resolve("../src/middleware/requireCeo");

const originalJwtSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = "ceo-authorization-test-secret";

const previousDatabase = require.cache[databasePath];
const previousAuth = require.cache[authPath];
const previousCeo = require.cache[ceoPath];

let databaseUser;
let requireCeo;

before(() => {
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: {
      query: async (_sql, params) => ({
        rows: databaseUser && params?.[0] === databaseUser.id
          ? [databaseUser]
          : []
      })
    }
  };
  delete require.cache[authPath];
  delete require.cache[ceoPath];
  requireCeo = require(ceoPath);
});

after(() => {
  for (const [filePath, cachedModule] of [
    [databasePath, previousDatabase],
    [authPath, previousAuth],
    [ceoPath, previousCeo]
  ]) {
    if (cachedModule) {
      require.cache[filePath] = cachedModule;
    } else {
      delete require.cache[filePath];
    }
  }

  if (originalJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = originalJwtSecret;
  }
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

async function authorize(roleClaim, user) {
  databaseUser = user;
  const token = jwt.sign(
    { id: "ceo-auth-test-user", role: roleClaim },
    process.env.JWT_SECRET,
    { expiresIn: "5m" }
  );
  const req = {
    headers: { authorization: `Bearer ${token}` }
  };
  const res = responseStub();
  let nextCalled = false;

  await requireCeo(req, res, () => {
    nextCalled = true;
  });

  return { req, res, nextCalled };
}

test("CEO access uses the current database role, not the JWT role claim", async () => {
  const result = await authorize("CUSTOMER", {
    id: "ceo-auth-test-user",
    email: "abubakarrabiuabubakar549@gmail.com",
    role: "CEO",
    status: "ACTIVE"
  });

  assert.equal(result.nextCalled, true);
  assert.equal(result.req.user.role, "CEO");
});

test("a customer with a CEO JWT role claim is denied", async () => {
  const result = await authorize("CEO", {
    id: "ceo-auth-test-user",
    email: "abubakarrabiuabubakar549@gmail.com",
    role: "CUSTOMER",
    status: "ACTIVE"
  });

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
});

test("inactive CEO accounts are denied", async () => {
  const result = await authorize("CEO", {
    id: "ceo-auth-test-user",
    email: "abubakarrabiuabubakar549@gmail.com",
    role: "CEO",
    status: "SUSPENDED"
  });

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
});

test("CEO role on any other email is denied", async () => {
  const result = await authorize("CEO", {
    id: "ceo-auth-test-user",
    email: "other@example.com",
    role: "CEO",
    status: "ACTIVE"
  });

  assert.equal(result.nextCalled, false);
  assert.equal(result.res.statusCode, 403);
});

test("CEO routes require a verified bearer token", async () => {
  const res = responseStub();
  let nextCalled = false;

  await requireCeo({ headers: {} }, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 401);
});
