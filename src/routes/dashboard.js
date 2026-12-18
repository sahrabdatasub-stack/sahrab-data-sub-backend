const express = require("express");
const authenticateToken = require("../middleware/auth");
const pool = require("../config/database");
const { getVisibleUserIds } = require("../services/userScope");
const {
  getSuccessfulAirtimeToCash
} = require("../services/ceoDashboard");

function safeInteger(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Dashboard total exceeds supported limits.");
  }
  return amount;
}

const router = express.Router();
router.get("/", authenticateToken, async (req, res) => {
  try {
    const userIds = await getVisibleUserIds(pool, req.user);
    const [users, transactions, airtimeToCash] = await Promise.all([
      pool.query(
        `SELECT COUNT(*)::text AS total_users,
                COUNT(*) FILTER (WHERE role = 'CUSTOMER')::text AS customers,
                COUNT(*) FILTER (WHERE role <> 'CUSTOMER')::text AS staff
         FROM users
         WHERE id = ANY($1::uuid[])`,
        [userIds]
      ),
      pool.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'SUCCESSFUL')::text
                  AS successful_transactions,
                COALESCE(SUM(amount_kobo) FILTER (
                  WHERE type = 'DATA_PURCHASE'
                    AND status = 'SUCCESSFUL'
                    AND COALESCE(metadata->>'refunded', 'false') <> 'true'
                ), 0)::text AS sales_kobo,
                COALESCE(SUM(
                  CASE
                    WHEN type = 'DATA_PURCHASE'
                      AND status = 'SUCCESSFUL'
                      AND COALESCE(metadata->>'refunded', 'false') <> 'true'
                      AND COALESCE(metadata->>'company_profit_kobo', '') ~ '^[0-9]+$'
                    THEN (metadata->>'company_profit_kobo')::bigint
                    ELSE 0
                  END
                ), 0)::text AS profit_kobo
         FROM transactions
         WHERE user_id = ANY($1::uuid[])`,
        [userIds]
      ),
      req.user.role === "CEO"
        ? getSuccessfulAirtimeToCash(pool)
        : Promise.resolve(null)
    ]);

    const dashboard = {
      role: req.user.role,
      total_users: safeInteger(users.rows[0].total_users),
      customers: safeInteger(users.rows[0].customers),
      staff: safeInteger(users.rows[0].staff),
      successful_transactions: safeInteger(
        transactions.rows[0].successful_transactions
      ),
      sales_kobo: safeInteger(transactions.rows[0].sales_kobo),
      profit_kobo: safeInteger(transactions.rows[0].profit_kobo)
    };
    if (airtimeToCash) {
      dashboard.airtime_to_cash = airtimeToCash;
    }

    return res.json({
      success: true,
      dashboard
    });
  } catch (error) {
    console.error("Dashboard retrieval failed:", error.code || error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve dashboard."
    });
  }
});

module.exports = router;
