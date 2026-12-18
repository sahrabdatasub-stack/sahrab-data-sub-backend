const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  canManageUser,
  getVisibleUserIds
} = require("../src/services/userScope");

test("CEO and ADMIN team scopes match their hierarchy boundaries", async () => {
  const allUsers = {
    query: async () => ({
      rows: [{ id: "ceo-id" }, { id: "admin-id" }, { id: "customer-id" }]
    })
  };
  assert.deepEqual(await getVisibleUserIds(allUsers, {
    id: "ceo-id",
    role: "CEO"
  }), ["ceo-id", "admin-id", "customer-id"]);

  const nonCeoUsers = {
    query: async (sql) => {
      assert.match(sql, /role <> 'CEO'/);
      return { rows: [{ id: "admin-id" }, { id: "customer-id" }] };
    }
  };
  assert.deepEqual(await getVisibleUserIds(nonCeoUsers, {
    id: "admin-id",
    role: "ADMIN"
  }), ["admin-id", "customer-id"]);
});

test("state manager scope is limited to their operating state", async () => {
  const pool = {
    async query(sql, params) {
      if (sql.includes("SELECT operating_state")) {
        return { rows: [{ operating_state: "Lagos" }] };
      }
      assert.deepEqual(params, ["Lagos", "manager-id"]);
      return { rows: [{ id: "team-leader-id" }, { id: "customer-id" }] };
    }
  };
  assert.deepEqual(await getVisibleUserIds(pool, {
    id: "manager-id",
    role: "STATE_MANAGER"
  }), ["team-leader-id", "customer-id"]);
});

test("team leaders see their recursive downline", async () => {
  const pool = {
    query: async (sql, params) => {
      assert.match(sql, /WITH RECURSIVE downline/);
      assert.deepEqual(params, ["leader-id"]);
      return { rows: [{ id: "customer-id" }] };
    }
  };
  assert.deepEqual(await getVisibleUserIds(pool, {
    id: "leader-id",
    role: "TEAM_LEADER"
  }), ["customer-id"]);
});

test("agents see only their direct customers", async () => {
  const pool = {
    query: async (sql, params) => {
      assert.match(sql, /recruited_by = \$1 AND role = 'CUSTOMER'/);
      assert.deepEqual(params, ["agent-id"]);
      return { rows: [{ id: "customer-id" }] };
    }
  };
  assert.deepEqual(await getVisibleUserIds(pool, {
    id: "agent-id",
    role: "AGENT"
  }), ["customer-id"]);
});

test("management denies CEO and equal or higher roles", async () => {
  const actor = { id: "agent-id", role: "AGENT" };
  const db = { query: async () => ({ rows: [{ 1: 1 }] }) };
  assert.equal(await canManageUser(db, actor, {
    id: "ceo-id",
    role: "CEO"
  }), false);
  assert.equal(await canManageUser(db, actor, {
    id: "other-agent",
    role: "AGENT"
  }), false);
  assert.equal(await canManageUser(db, actor, {
    id: "manager-id",
    role: "STATE_MANAGER"
  }), false);
});

test("agents can manage only their direct customers", async () => {
  const actor = { id: "agent-id", role: "AGENT" };
  const db = {
    query: async (sql, params) => {
      assert.match(sql, /recruited_by = \$1 AND id = \$2 AND role = 'CUSTOMER'/);
      assert.deepEqual(params, ["agent-id", "customer-id"]);
      return { rows: [{ 1: 1 }] };
    }
  };
  assert.equal(await canManageUser(db, actor, {
    id: "customer-id",
    role: "CUSTOMER"
  }), true);
});
