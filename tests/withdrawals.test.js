const { test } = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const {
  MIN_WITHDRAWAL_KOBO,
  WITHDRAWAL_FEE_KOBO,
  WithdrawalError,
  createWithdrawal,
  reviewWithdrawal
} = require("../src/services/withdrawals");

const requestBody = {
  amount_kobo: 100000,
  bank_name: "Test Bank",
  account_number: "0123456789",
  account_name: "Test Customer",
  transaction_pin: "1234"
};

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

test("withdrawal rules use exact integer kobo amounts", () => {
  assert.equal(MIN_WITHDRAWAL_KOBO, 100000);
  assert.equal(WITHDRAWAL_FEE_KOBO, 10000);
});

test("withdrawal below N1000 is rejected before connecting to the database", async () => {
  await assert.rejects(
    createWithdrawal(
      { connect: async () => { throw new Error("unexpected database access"); } },
      "customer-id",
      { ...requestBody, amount_kobo: 99999 },
      "withdrawal-key-1"
    ),
    (error) => error instanceof WithdrawalError &&
      error.code === "WITHDRAWAL_BELOW_MINIMUM"
  );
});

test("request debits amount plus fee and creates balanced ledger entries", async () => {
  const pinHash = await bcrypt.hash("1234", 4);
  const { calls, client } = fakeClient(async (sql) => {
    if (sql.includes("SELECT wr.id")) return { rows: [] };
    if (sql.includes("SELECT w.id, w.balance_kobo")) {
      return {
        rows: [{
          id: "wallet-id",
          balance_kobo: "200000",
          role: "CUSTOMER",
          status: "ACTIVE"
        }]
      };
    }
    if (sql.includes("SELECT transaction_pin_hash")) {
      return {
        rows: [{
          transaction_pin_hash: pinHash,
          pin_failed_attempts: 0,
          pin_locked_until: null
        }]
      };
    }
    if (sql.includes("INSERT INTO transactions")) {
      return { rows: [{ id: "transaction-id" }] };
    }
    if (sql.includes("INSERT INTO withdrawal_requests")) {
      return {
        rows: [{
          id: "withdrawal-id",
          user_id: "customer-id",
          amount_kobo: "100000",
          fee_kobo: "10000",
          bank_name: "Test Bank",
          account_number: "0123456789",
          account_name: "Test Customer",
          status: "PENDING",
          created_at: new Date()
        }]
      };
    }
    return { rows: [] };
  });

  const result = await createWithdrawal(
    { connect: async () => client },
    "customer-id",
    requestBody,
    "withdrawal-key-123"
  );
  const walletDebit = calls.find(({ sql }) => sql.includes("UPDATE wallets"));
  const ledger = calls.find(({ sql }) => sql.includes("INSERT INTO ledger_entries"));

  assert.equal(result.request.amount_kobo, 100000);
  assert.equal(result.request.fee_kobo, 10000);
  assert.equal(walletDebit.params[0], 110000);
  assert.deepEqual(ledger.params, ["transaction-id", 110000, 100000, 10000]);
  assert.equal(calls.some(({ sql }) => sql === "COMMIT"), true);
});

test("rejecting a withdrawal refunds amount and fee under the same transaction", async () => {
  const { calls, client } = fakeClient(async (sql) => {
    if (sql.includes("SELECT wr.*, t.reference")) {
      return {
        rows: [{
          id: "withdrawal-id",
          user_id: "customer-id",
          transaction_id: "transaction-id",
          amount_kobo: "100000",
          fee_kobo: "10000",
          status: "PENDING",
          transaction_status: "PENDING",
          reference: "WD-reference",
          bank_name: "Test Bank",
          account_number: "0123456789",
          account_name: "Test Customer",
          created_at: new Date()
        }]
      };
    }
    if (sql.includes("SELECT id FROM wallets")) {
      return { rows: [{ id: "wallet-id" }] };
    }
    if (sql.includes("UPDATE withdrawal_requests")) {
      return {
        rows: [{
          id: "withdrawal-id",
          user_id: "customer-id",
          amount_kobo: "100000",
          fee_kobo: "10000",
          status: "REJECTED",
          bank_name: "Test Bank",
          account_number: "0123456789",
          account_name: "Test Customer",
          created_at: new Date(),
          review_note: "Account details could not be verified."
        }]
      };
    }
    return { rows: [] };
  });

  const result = await reviewWithdrawal(
    { connect: async () => client },
    "withdrawal-id",
    "ceo-id",
    "REJECTED",
    "Account details could not be verified."
  );
  const walletCredit = calls.find(({ sql }) => sql.includes("UPDATE wallets"));
  const reversal = calls.find(({ sql }) => sql.includes("INSERT INTO ledger_entries"));

  assert.equal(walletCredit.params[0], 110000);
  assert.deepEqual(reversal.params, ["transaction-id", "100000", "10000", 110000]);
  assert.equal(result.request.status, "REJECTED");
  assert.equal(result.manual_payout_required, false);
});

test("approving a withdrawal records review but does not claim to transfer funds", async () => {
  const { calls, client } = fakeClient(async (sql) => {
    if (sql.includes("SELECT wr.*, t.reference")) {
      return {
        rows: [{
          id: "withdrawal-id",
          user_id: "customer-id",
          transaction_id: "transaction-id",
          amount_kobo: "100000",
          fee_kobo: "10000",
          status: "PENDING",
          transaction_status: "PENDING",
          reference: "WD-reference",
          bank_name: "Test Bank",
          account_number: "0123456789",
          account_name: "Test Customer",
          created_at: new Date()
        }]
      };
    }
    if (sql.includes("UPDATE withdrawal_requests")) {
      return {
        rows: [{
          id: "withdrawal-id",
          user_id: "customer-id",
          amount_kobo: "100000",
          fee_kobo: "10000",
          status: "APPROVED",
          bank_name: "Test Bank",
          account_number: "0123456789",
          account_name: "Test Customer",
          created_at: new Date()
        }]
      };
    }
    return { rows: [] };
  });

  const result = await reviewWithdrawal(
    { connect: async () => client },
    "withdrawal-id",
    "ceo-id",
    "APPROVED"
  );

  assert.equal(result.request.status, "APPROVED");
  assert.equal(result.manual_payout_required, true);
  assert.equal(calls.some(({ sql }) => sql.includes("UPDATE wallets")), false);
  assert.equal(
    calls.some(({ sql, params }) =>
      sql.includes("UPDATE transactions") &&
      params[0] === "transaction-id" &&
      JSON.parse(params[1]).payout_status === "MANUAL_PAYOUT_REQUIRED"
    ),
    true
  );
});

test("rejection requires a review reason", async () => {
  await assert.rejects(
    reviewWithdrawal({}, "withdrawal-id", "ceo-id", "REJECTED", ""),
    (error) => error instanceof WithdrawalError &&
      error.code === "REJECTION_REASON_REQUIRED"
  );
});
