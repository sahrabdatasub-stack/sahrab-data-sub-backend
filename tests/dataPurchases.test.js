const { test } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const {
  normalizeSupplierStatus,
  submitDataPurchase
} = require("../src/services/dataPurchases");

function fakePool() {
  const calls = [];
  const state = { transaction: null, balance: 100000 };
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes("FROM transactions") && sql.includes("idempotency_key")) {
        return { rows: state.transaction ? [state.transaction] : [] };
      }
      if (sql.includes("FROM wallets w") && sql.includes("FOR UPDATE OF w, u")) {
        return {
          rows: [{
            id: "wallet-id",
            balance_kobo: String(state.balance),
            role: "CUSTOMER",
            status: "ACTIVE"
          }]
        };
      }
      if (sql.includes("SELECT transaction_pin_hash")) {
        return {
          rows: [{
            transaction_pin_hash: client.pinHash,
            pin_failed_attempts: 0,
            pin_locked_until: null
          }]
        };
      }
      if (sql.includes("INSERT INTO transactions")) {
        state.transaction = {
          id: "transaction-id",
          reference: params[1],
          status: "PENDING",
          amount_kobo: params[2],
          metadata: JSON.parse(params[4])
        };
        return { rows: [state.transaction] };
      }
      if (sql.includes("UPDATE wallets") && sql.includes("balance_kobo = balance_kobo -")) {
        state.balance -= params[0];
      }
      if (sql.includes("UPDATE wallets") && sql.includes("balance_kobo = balance_kobo +")) {
        state.balance += params[0];
      }
      if (sql.includes("FROM transactions") && sql.includes("FOR UPDATE")) {
        return { rows: state.transaction ? [{
          ...state.transaction,
          user_id: "customer-id"
        }] : [] };
      }
      if (sql.includes("SELECT id FROM wallets")) {
        return { rows: [{ id: "wallet-id" }] };
      }
      if (sql.includes("UPDATE transactions") && sql.includes("SET status =")) {
        state.transaction.status = params[1];
      }
      return { rows: [] };
    },
    release() {}
  };
  return {
    calls,
    state,
    pool: {
      connect: async () => client,
      query: client.query.bind(client)
    },
    setPinHash(hash) {
      client.pinHash = hash;
    }
  };
}

test("supplier status parsing distinguishes final and pending responses", () => {
  assert.equal(normalizeSupplierStatus({ data: { status: "completed" } }), "SUCCESSFUL");
  assert.equal(normalizeSupplierStatus({ status: "failed" }), "FAILED");
  assert.equal(normalizeSupplierStatus({ message: "processing" }), "PENDING");
});

test("purchase debit is atomic and idempotent while supplier status is pending", async () => {
  const fake = fakePool();
  fake.setPinHash(await bcrypt.hash("1234", 4));
  let providerCalls = 0;
  const options = {
    userId: "customer-id",
    idempotencyKey: "purchase-key-123",
    payload: {
      phone: "08030000000",
      plan_id: "546",
      network: "mtn",
      amount_kobo: 50000,
      transaction_pin: "1234"
    },
    purchaseProvider: async () => {
      providerCalls += 1;
      return { status: "pending" };
    }
  };
  const first = await submitDataPurchase(fake.pool, options);
  const repeated = await submitDataPurchase(fake.pool, options);

  assert.equal(first.status, "PENDING");
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.reference, first.reference);
  assert.equal(providerCalls, 1);
  assert.equal(fake.state.balance, 50000);
  assert.equal(fake.calls.filter(({ sql }) => sql.includes("balance_kobo = balance_kobo -")).length, 1);
  assert.ok(fake.calls.some(({ sql }) => sql.includes("INSERT INTO ledger_entries")));
  assert.ok(fake.calls.some(({ sql }) => sql === "COMMIT"));
});

test("confirmed supplier failure refunds the wallet and marks the purchase failed", async () => {
  const fake = fakePool();
  fake.setPinHash(await bcrypt.hash("1234", 4));
  const result = await submitDataPurchase(fake.pool, {
    userId: "customer-id",
    idempotencyKey: "purchase-key-456",
    payload: {
      phone: "08030000000",
      plan_id: "530",
      network: "mtn",
      amount_kobo: 25000,
      transaction_pin: "1234"
    },
    purchaseProvider: async () => ({ data: { status: "failed" } })
  });

  assert.equal(result.status, "FAILED");
  assert.equal(fake.state.balance, 100000);
  assert.equal(fake.state.transaction.status, "FAILED");
  assert.equal(fake.calls.filter(({ sql }) =>
    sql.includes("balance_kobo = balance_kobo +")
  ).length, 1);
  assert.equal(fake.calls.filter(({ sql }) =>
    sql.includes("INSERT INTO ledger_entries")
  ).length, 2);
});
