const { test } = require("node:test");
const assert = require("node:assert/strict");
const { getCeoDashboard, safeInteger } = require("../src/services/ceoDashboard");

test("CEO dashboard maps database totals and staff performance", async () => {
  const pool = {
    async query(sql) {
      if (sql.includes("SELECT u.id")) {
        return {
          rows: [{
            id: "staff-id",
            full_name: "Staff Member",
            email: "staff@example.com",
            role: "AGENT",
            transaction_count: 3,
            successful_count: 2,
            failed_count: 1,
            pending_count: 0,
            successful_amount_kobo: "1200"
          }]
        };
      }
      if (sql.includes("FROM withdrawal_requests")) {
        return {
          rows: [{
            pending_count: "1",
            approved_count: "2",
            outstanding_amount_kobo: "300000"
          }]
        };
      }
      if (sql.includes("FROM a2c_requests request")) {
        return {
          rows: [{
            id: "2fast-transaction-id",
            user_id: "customer-id",
            full_name: "Customer",
            reference: "2FAST-ref",
            created_at: new Date("2026-01-01T00:00:00.000Z"),
            total_count: "1"
          }]
        };
      }

      return {
        rows: [{
          total_users: "12",
          sales_kobo: "5000",
          profit_kobo: "700",
          refunds_kobo: "300"
        }]
      };
    }
  };

  assert.deepEqual(await getCeoDashboard(pool), {
    total_users: 12,
    sales_kobo: 5000,
    profit_kobo: 700,
    refunds_kobo: 300,
    withdrawals: {
      pending_count: 1,
      approved_count: 2,
      outstanding_amount_kobo: 300000
    },
    airtime_to_cash: {
      count: 1,
      transactions: [{
        id: "2fast-transaction-id",
        user_id: "customer-id",
        full_name: "Customer",
        reference: "2FAST-ref",
        created_at: new Date("2026-01-01T00:00:00.000Z")
      }]
    },
    staff_performance: [{
      id: "staff-id",
      full_name: "Staff Member",
      email: "staff@example.com",
      role: "AGENT",
      transaction_count: 3,
      successful_count: 2,
      failed_count: 1,
      pending_count: 0,
      successful_amount_kobo: 1200
    }]
  });
});

test("CEO dashboard rejects totals that cannot be represented exactly", () => {
  assert.throws(
    () => safeInteger("9007199254740992", "sales"),
    /exceeds supported limits/
  );
});
