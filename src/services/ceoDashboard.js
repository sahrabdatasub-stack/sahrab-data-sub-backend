function safeInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`CEO dashboard ${field} exceeds supported limits.`);
  }
  return parsed;
}

async function getSuccessfulAirtimeToCash(pool) {
  const result = await pool.query(
    `SELECT request.id, request.user_id, u.full_name,
            request.provider_reference AS reference, request.created_at,
            (COUNT(*) OVER ())::text AS total_count
     FROM a2c_requests request
     JOIN users u ON u.id = request.user_id
     WHERE request.status = 'SUCCESSFUL'
     ORDER BY request.created_at DESC
     LIMIT 100`
  );
  return {
    count: result.rows.length
      ? safeInteger(result.rows[0].total_count, "2FAST transaction count")
      : 0,
    transactions: result.rows.map((row) => ({
      id: row.id,
      user_id: row.user_id,
      full_name: row.full_name,
      reference: row.reference,
      created_at: row.created_at
    }))
  };
}

async function getCeoDashboard(pool) {
  const [
    summaryResult,
    staffResult,
    withdrawalResult,
    airtimeToCashResult
  ] = await Promise.all([
    pool.query(
      `SELECT
         (SELECT COUNT(*)::text FROM users) AS total_users,
         COALESCE(SUM(amount_kobo) FILTER (
           WHERE type = 'DATA_PURCHASE'
             AND status = 'SUCCESSFUL'
             AND refund_of_transaction_id IS NULL
             AND COALESCE(metadata->>'refunded', 'false') <> 'true'
         ), 0)::text AS sales_kobo,
         COALESCE(SUM(
           CASE
             WHEN type = 'DATA_PURCHASE'
               AND status = 'SUCCESSFUL'
               AND refund_of_transaction_id IS NULL
               AND COALESCE(metadata->>'refunded', 'false') <> 'true'
               AND COALESCE(metadata->>'company_profit_kobo', '') ~ '^[0-9]+$'
             THEN (metadata->>'company_profit_kobo')::bigint
             ELSE 0
           END
         ), 0)::text AS profit_kobo,
         COALESCE(SUM(amount_kobo) FILTER (
           WHERE type = 'DATA_PURCHASE_REFUND'
             AND status = 'SUCCESSFUL'
         ), 0)::text AS refunds_kobo
       FROM transactions`
    ),
    pool.query(
      `SELECT u.id, u.full_name, u.email, u.role,
              COUNT(t.id)::int AS transaction_count,
              COUNT(t.id) FILTER (WHERE t.status = 'SUCCESSFUL')::int
                AS successful_count,
              COUNT(t.id) FILTER (WHERE t.status = 'FAILED')::int
                AS failed_count,
              COUNT(t.id) FILTER (WHERE t.status = 'PENDING')::int
                AS pending_count,
              COALESCE(SUM(t.amount_kobo) FILTER (
                WHERE t.status = 'SUCCESSFUL'
                  AND COALESCE(t.metadata->>'refunded', 'false') <> 'true'
              ), 0)::text AS successful_amount_kobo
       FROM users u
       LEFT JOIN transactions t ON t.user_id = u.id
       WHERE u.role IN ('ADMIN', 'STATE_MANAGER', 'TEAM_LEADER', 'AGENT')
       GROUP BY u.id
       ORDER BY u.created_at DESC`
    ),
    pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'PENDING')::text
           AS pending_count,
         COALESCE(SUM(amount_kobo) FILTER (
           WHERE status IN ('PENDING', 'APPROVED')
         ), 0)::text AS outstanding_amount_kobo,
         COUNT(*) FILTER (WHERE status = 'APPROVED')::text
           AS approved_count
       FROM withdrawal_requests`
    ),
    getSuccessfulAirtimeToCash(pool)
  ]);

  const summary = summaryResult.rows[0];
  return {
    total_users: safeInteger(summary.total_users, "user count"),
    sales_kobo: safeInteger(summary.sales_kobo, "sales"),
    profit_kobo: safeInteger(summary.profit_kobo, "profit"),
    refunds_kobo: safeInteger(summary.refunds_kobo, "refunds"),
    withdrawals: {
      pending_count: safeInteger(
        withdrawalResult.rows[0].pending_count,
        "pending withdrawal count"
      ),
      approved_count: safeInteger(
        withdrawalResult.rows[0].approved_count,
        "approved withdrawal count"
      ),
      outstanding_amount_kobo: safeInteger(
        withdrawalResult.rows[0].outstanding_amount_kobo,
        "withdrawals"
      )
    },
    airtime_to_cash: airtimeToCashResult,
    staff_performance: staffResult.rows.map((row) => ({
      id: row.id,
      full_name: row.full_name,
      email: row.email,
      role: row.role,
      transaction_count: row.transaction_count,
      successful_count: row.successful_count,
      failed_count: row.failed_count,
      pending_count: row.pending_count,
      successful_amount_kobo: safeInteger(
        row.successful_amount_kobo,
        "staff sales"
      )
    }))
  };
}

module.exports = {
  getCeoDashboard,
  getSuccessfulAirtimeToCash,
  safeInteger
};
