const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  RefundError,
  refundSuccessfulDataPurchase
} = require("../src/services/ceoRefunds");

function fakeClient(queryHandler) {
  const calls = [];
  return {
    calls,
    client: {
      async query(sql, params = []) {
        calls.push({ sql, params });
        return queryHandler(sql, params);
      },
      release() {}
    }
  };
}

test("CEO refund credits wallet and records the linked refund ledger entry", async () => {
  const { calls, client } = fakeClient(async (sql) => {
    if (sql.includes("FROM transactions") && sql.includes("FOR UPDATE")) {
      return {
        rows: [{
          id: "original-id",
          user_id: "customer-id",
          reference: "SD-original",
          type: "DATA_PURCHASE",
          amount_kobo: "25000",
          status: "SUCCESSFUL",
          metadata: { company_profit_kobo: 2500 }
        }]
      };
    }
    if (sql.includes("SELECT id") && sql.includes("refund_of_transaction_id")) {
      return { rows: [] };
    }
    if (sql.includes("FROM wallets")) {
      return { rows: [{ id: "wallet-id", balance_kobo: "0" }] };
    }
    if (sql.includes("INSERT INTO transactions")) {
      return { rows: [{ id: "refund-id" }] };
    }
    return { rows: [] };
  });

  const result = await refundSuccessfulDataPurchase(
    { connect: async () => client },
    "original-id",
    "ceo-id",
    "Customer was charged for an incorrect plan."
  );
  const walletCredit = calls.find(({ sql }) => sql.includes("UPDATE wallets"));
  const refundMetadata = calls.find(({ sql }) =>
    sql.includes("UPDATE transactions") && sql.includes("SET metadata")
  );

  assert.equal(walletCredit.params[0], 25000);
  assert.equal(result.amount_kobo, 25000);
  assert.equal(result.status, "SUCCESSFUL");
  assert.ok(refundMetadata);
  assert.equal(JSON.parse(refundMetadata.params[1]).refunded, true);
});

test("CEO refund rejects transactions that are not successful data purchases", async () => {
  const { client } = fakeClient(async () => ({
    rows: [{
      id: "transaction-id",
      user_id: "customer-id",
      reference: "TX",
      type: "WALLET_FUNDING",
      amount_kobo: "25000",
      status: "SUCCESSFUL",
      metadata: {}
    }]
  }));

  await assert.rejects(
    refundSuccessfulDataPurchase(
      { connect: async () => client },
      "transaction-id",
      "ceo-id",
      "Refund reason."
    ),
    (error) => error instanceof RefundError &&
      error.code === "TRANSACTION_NOT_REFUNDABLE"
  );
});

test("CEO refund rejects an already-refunded transaction", async () => {
  const { client } = fakeClient(async (sql) => {
    if (sql.includes("FROM transactions") && sql.includes("FOR UPDATE")) {
      return {
        rows: [{
          id: "original-id",
          user_id: "customer-id",
          reference: "SD-original",
          type: "DATA_PURCHASE",
          amount_kobo: "25000",
          status: "SUCCESSFUL",
          metadata: { refunded: true }
        }]
      };
    }
    return { rows: [] };
  });

  await assert.rejects(
    refundSuccessfulDataPurchase(
      { connect: async () => client },
      "original-id",
      "ceo-id",
      "Duplicate refund attempt."
    ),
    (error) => error instanceof RefundError &&
      error.code === "TRANSACTION_ALREADY_REFUNDED"
  );
});
