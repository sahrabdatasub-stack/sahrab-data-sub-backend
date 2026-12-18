const COMMISSION_RATE_TENTHS_OF_PERCENT = Object.freeze({
  AGENT: 50,
  TEAM_LEADER: 20,
  STATE_MANAGER: 10,
  ADMIN: 5
});

function toSafeKobo(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Company profit exceeds supported limits.");
  }
  return amount;
}

function percentageOf(amount, rateTenthsOfPercent) {
  return Number(
    (BigInt(amount) * BigInt(rateTenthsOfPercent)) / 1000n
  );
}

async function settleSaleCommission(client, transactionId, customerId, profitKobo) {
  const profit = toSafeKobo(profitKobo);
  if (profit === 0) return [];

  const hierarchy = await client.query(
    `WITH RECURSIVE ancestors AS (
       SELECT id, role, recruited_by, 0 AS depth
       FROM users
       WHERE id = $1
       UNION ALL
       SELECT parent.id, parent.role, parent.recruited_by, child.depth + 1
       FROM users parent
       JOIN ancestors child ON parent.id = child.recruited_by
     )
     SELECT id, role, depth
     FROM ancestors
     WHERE role IN ('AGENT', 'TEAM_LEADER', 'STATE_MANAGER', 'ADMIN')
     ORDER BY depth`,
    [customerId]
  );
  const ceoResult = await client.query(
    "SELECT id FROM users WHERE role = 'CEO' ORDER BY created_at LIMIT 1"
  );
  if (!ceoResult.rows.length) {
    throw new Error("CEO account is missing; sale commission cannot be settled.");
  }

  const beneficiaryByRole = new Map();
  for (const row of hierarchy.rows) {
    if (!beneficiaryByRole.has(row.role)) {
      beneficiaryByRole.set(row.role, row.id);
    }
  }

  const payouts = [];
  let distributed = 0;
  for (const [role, rate] of Object.entries(COMMISSION_RATE_TENTHS_OF_PERCENT)) {
    const userId = beneficiaryByRole.get(role);
    if (!userId) continue;
    const amount = percentageOf(profit, rate);
    if (amount === 0) continue;
    payouts.push({ userId, role, amount });
    distributed += amount;
  }
  payouts.push({
    userId: ceoResult.rows[0].id,
    role: "CEO",
    amount: profit - distributed
  });

  const beneficiaryIds = [...new Set(payouts.map((payout) => payout.userId))];
  await client.query(
    `INSERT INTO wallets (user_id, balance_kobo, currency)
     SELECT id, 0, 'NGN'
     FROM users
     WHERE id = ANY($1::uuid[])
     ON CONFLICT (user_id) DO NOTHING`,
    [beneficiaryIds]
  );
  await client.query(
    `SELECT id
     FROM wallets
     WHERE user_id = ANY($1::uuid[])
     ORDER BY user_id
     FOR UPDATE`,
    [beneficiaryIds]
  );

  for (const payout of payouts) {
    await client.query(
      `INSERT INTO commission_payouts
       (transaction_id, beneficiary_id, role, amount_kobo)
       VALUES ($1, $2, $3, $4)`,
      [transactionId, payout.userId, payout.role, payout.amount]
    );
    await client.query(
      `UPDATE wallets
       SET balance_kobo = balance_kobo + $1, updated_at = NOW()
       WHERE user_id = $2`,
      [payout.amount, payout.userId]
    );
    await client.query(
      `INSERT INTO ledger_entries
       (transaction_id, account_code, entry_type, amount_kobo)
       VALUES ($1, $2, 'CREDIT', $3)`,
      [transactionId, `COMMISSION:${payout.userId}`, payout.amount]
    );
  }
  await client.query(
    `INSERT INTO ledger_entries
     (transaction_id, account_code, entry_type, amount_kobo)
     VALUES ($1, 'COMPANY_PROFIT', 'DEBIT', $2)`,
    [transactionId, profit]
  );

  return payouts;
}

module.exports = {
  COMMISSION_RATE_TENTHS_OF_PERCENT,
  percentageOf,
  settleSaleCommission
};
