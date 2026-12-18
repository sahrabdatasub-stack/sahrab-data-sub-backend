const { test } = require("node:test");
const assert = require("node:assert/strict");
const { settleSaleCommission } = require("../src/services/commissions");

function fakeClient() {
  const payouts = [];
  const walletCredits = [];
  const ledgerEntries = [];
  return {
    payouts,
    walletCredits,
    ledgerEntries,
    async query(sql, params = []) {
      if (sql.includes("WITH RECURSIVE ancestors")) {
        return {
          rows: [
            { id: "agent-id", role: "AGENT", depth: 1 },
            { id: "leader-id", role: "TEAM_LEADER", depth: 2 },
            { id: "manager-id", role: "STATE_MANAGER", depth: 3 },
            { id: "admin-id", role: "ADMIN", depth: 4 }
          ]
        };
      }
      if (sql.includes("SELECT id FROM users WHERE role = 'CEO'")) {
        return { rows: [{ id: "ceo-id" }] };
      }
      if (sql.includes("INSERT INTO commission_payouts")) {
        payouts.push(params);
      }
      if (sql.includes("UPDATE wallets")) {
        walletCredits.push(params);
      }
      if (sql.includes("INSERT INTO ledger_entries")) {
        ledgerEntries.push(params);
      }
      return { rows: [] };
    }
  };
}

test("commission shares are exact integer-kobo percentages of company profit", async () => {
  const client = fakeClient();
  const payouts = await settleSaleCommission(
    client,
    "transaction-id",
    "customer-id",
    100001
  );

  assert.deepEqual(
    payouts.map(({ role, amount }) => [role, amount]),
    [
      ["AGENT", 5000],
      ["TEAM_LEADER", 2000],
      ["STATE_MANAGER", 1000],
      ["ADMIN", 500],
      ["CEO", 91501]
    ]
  );
  assert.equal(payouts.reduce((sum, payout) => sum + payout.amount, 0), 100001);
  assert.equal(client.walletCredits.length, 5);
  assert.equal(client.ledgerEntries.length, 6);
});

test("CEO receives all profit when the customer has no agent commission chain", async () => {
  const client = fakeClient();
  client.query = async (sql, params = []) => {
    if (sql.includes("WITH RECURSIVE ancestors")) return { rows: [] };
    if (sql.includes("SELECT id FROM users WHERE role = 'CEO'")) {
      return { rows: [{ id: "ceo-id" }] };
    }
    if (sql.includes("UPDATE wallets")) client.walletCredits.push(params);
    return { rows: [] };
  };

  const payouts = await settleSaleCommission(
    client,
    "transaction-id",
    "customer-id",
    12345
  );
  assert.deepEqual(payouts, [
    { userId: "ceo-id", role: "CEO", amount: 12345 }
  ]);
});
