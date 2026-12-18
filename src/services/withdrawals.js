const crypto = require("node:crypto");
const { verifyPinWithLock } = require("./accountSecurity");

const MIN_WITHDRAWAL_KOBO = 100000;
const WITHDRAWAL_FEE_KOBO = 10000;

class WithdrawalError extends Error {
  constructor(message, status = 400, code = "WITHDRAWAL_ERROR") {
    super(message);
    this.name = "WithdrawalError";
    this.status = status;
    this.code = code;
  }
}

function toSafeInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new WithdrawalError(
      `${field} exceeds supported limits.`,
      500,
      "WITHDRAWAL_AMOUNT_UNSAFE"
    );
  }
  return parsed;
}

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function mapRequest(row) {
  return {
    id: row.id,
    reference: row.reference,
    user_id: row.user_id,
    full_name: row.full_name,
    email: row.email,
    amount_kobo: toSafeInteger(row.amount_kobo, "Withdrawal amount"),
    fee_kobo: toSafeInteger(row.fee_kobo, "Withdrawal fee"),
    status: row.status,
    bank_name: row.bank_name,
    account_number: row.account_number,
    account_name: row.account_name,
    review_note: row.review_note,
    reviewed_at: row.reviewed_at,
    created_at: row.created_at
  };
}

async function createWithdrawal(pool, userId, payload, idempotencyKey) {
  payload = payload || {};
  const amount = Number(payload.amount_kobo);
  if (!Number.isSafeInteger(amount) || amount < MIN_WITHDRAWAL_KOBO) {
    throw new WithdrawalError(
      "Minimum withdrawal is N1,000.",
      400,
      "WITHDRAWAL_BELOW_MINIMUM"
    );
  }

  const bankName = cleanText(payload.bank_name, 100);
  const accountNumber = String(payload.account_number || "").trim();
  const requestKey = typeof idempotencyKey === "string"
    ? idempotencyKey.trim()
    : "";
  const accountName = cleanText(payload.account_name, 150);
  if (
    !bankName ||
    !/^\d{10}$/.test(accountNumber) ||
    !accountName
  ) {
    throw new WithdrawalError(
      "Valid bank name, 10-digit account number and account name are required.",
      400,
      "INVALID_BANK_DETAILS"
    );
  }

  if (
    requestKey.length < 8 ||
    requestKey.length > 120
  ) {
    throw new WithdrawalError(
      "A valid Idempotency-Key header is required.",
      400,
      "INVALID_IDEMPOTENCY_KEY"
    );
  }

  const totalDebit = amount + WITHDRAWAL_FEE_KOBO;
  if (!Number.isSafeInteger(totalDebit)) {
    throw new WithdrawalError(
      "Withdrawal amount exceeds supported limits.",
      400,
      "INVALID_WITHDRAWAL_AMOUNT"
    );
  }

  const client = await pool.connect();
  let transactionFinished = false;
  try {
    await client.query("BEGIN");

    const duplicate = await client.query(
      `SELECT wr.id, wr.user_id, wr.amount_kobo, wr.fee_kobo,
              wr.bank_name, wr.account_number, wr.account_name,
              wr.status, wr.review_note, wr.reviewed_at, wr.created_at,
              t.reference, t.idempotency_key
       FROM withdrawal_requests wr
       JOIN transactions t ON t.id = wr.transaction_id
       WHERE wr.user_id = $1 AND t.idempotency_key = $2
       FOR UPDATE OF wr`,
      [userId, requestKey]
    );
    if (duplicate.rows.length) {
      const existing = duplicate.rows[0];
      const sameRequest =
        Number(existing.amount_kobo) === amount &&
        existing.bank_name === bankName &&
        existing.account_number === accountNumber &&
        existing.account_name === accountName;
      if (!sameRequest) {
        await client.query("ROLLBACK");
        transactionFinished = true;
        throw new WithdrawalError(
          "This Idempotency-Key was already used for a different withdrawal.",
          409,
          "IDEMPOTENCY_CONFLICT"
        );
      }
      await client.query("COMMIT");
      transactionFinished = true;
      return { duplicate: true, request: mapRequest(existing) };
    }

    const walletResult = await client.query(
      `SELECT w.id, w.balance_kobo, u.role, u.status
       FROM wallets w
       JOIN users u ON u.id = w.user_id
       WHERE w.user_id = $1
       FOR UPDATE OF w, u`,
      [userId]
    );
    if (!walletResult.rows.length) {
      throw new WithdrawalError("Wallet not found.", 404, "WALLET_NOT_FOUND");
    }

    const wallet = walletResult.rows[0];
    if (wallet.role !== "CUSTOMER" || wallet.status !== "ACTIVE") {
      throw new WithdrawalError(
        "Active customer account required.",
        403,
        "WITHDRAWAL_NOT_ALLOWED"
      );
    }

    const pin = await verifyPinWithLock(
      client,
      userId,
      payload.transaction_pin,
      { required: true }
    );
    if (!pin.valid) {
      await client.query("COMMIT");
      transactionFinished = true;
      throw new WithdrawalError(
        pin.code === "PIN_LOCKED"
          ? "Transaction PIN is temporarily locked."
          : "A valid transaction PIN is required.",
        403,
        pin.code === "PIN_LOCKED" ? "PIN_LOCKED" : "INVALID_TRANSACTION_PIN"
      );
    }

    const balance = toSafeInteger(wallet.balance_kobo, "Wallet balance");
    if (balance < totalDebit) {
      throw new WithdrawalError(
        "Insufficient wallet balance for withdrawal and fee.",
        400,
        "INSUFFICIENT_BALANCE"
      );
    }

    const reference = `WD${crypto.randomUUID().replace(/-/g, "")}`;
    const metadata = {
      withdrawal_fee_kobo: WITHDRAWAL_FEE_KOBO,
      payout_status: "AWAITING_CEO_APPROVAL"
    };
    const transaction = await client.query(
      `INSERT INTO transactions
       (user_id, reference, type, amount_kobo, status, provider,
        description, idempotency_key, metadata)
       VALUES ($1, $2, 'WITHDRAWAL', $3, 'PENDING', 'MANUAL',
               'Wallet withdrawal request', $4, $5::jsonb)
       RETURNING id`,
      [
        userId,
        reference,
        amount,
        requestKey,
        JSON.stringify(metadata)
      ]
    );
    const transactionId = transaction.rows[0].id;

    await client.query(
      `UPDATE wallets
       SET balance_kobo = balance_kobo - $1, updated_at = NOW()
       WHERE id = $2`,
      [totalDebit, wallet.id]
    );
    await client.query(
      `INSERT INTO ledger_entries
       (transaction_id, account_code, entry_type, amount_kobo)
       VALUES
       ($1, 'CUSTOMER_WALLET_LIABILITY', 'DEBIT', $2),
       ($1, 'WITHDRAWAL_PAYABLE', 'CREDIT', $3),
       ($1, 'WITHDRAWAL_FEE_REVENUE', 'CREDIT', $4)`,
      [transactionId, totalDebit, amount, WITHDRAWAL_FEE_KOBO]
    );
    const request = await client.query(
      `INSERT INTO withdrawal_requests
       (user_id, transaction_id, amount_kobo, fee_kobo,
        bank_name, account_number, account_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, user_id, amount_kobo, fee_kobo, bank_name,
                 account_number, account_name, status, review_note,
                 reviewed_at, created_at`,
      [
        userId,
        transactionId,
        amount,
        WITHDRAWAL_FEE_KOBO,
        bankName,
        accountNumber,
        accountName
      ]
    );

    await client.query("COMMIT");
    transactionFinished = true;
    return {
      duplicate: false,
      request: mapRequest({
        ...request.rows[0],
        reference,
        user_id: userId
      })
    };
  } catch (error) {
    if (!transactionFinished) {
      await client.query("ROLLBACK");
    }
    if (error.code === "23505") {
      throw new WithdrawalError(
        "This withdrawal request has already been submitted.",
        409,
        "DUPLICATE_WITHDRAWAL"
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listWithdrawals(pool, { userId, status, limit = 100 } = {}) {
  const result = await pool.query(
    `SELECT wr.id, wr.user_id, wr.amount_kobo, wr.fee_kobo,
            wr.bank_name, wr.account_number, wr.account_name,
            wr.status, wr.review_note, wr.reviewed_at, wr.created_at,
            t.reference, u.full_name, u.email
     FROM withdrawal_requests wr
     JOIN transactions t ON t.id = wr.transaction_id
     JOIN users u ON u.id = wr.user_id
     WHERE ($1::uuid IS NULL OR wr.user_id = $1)
       AND ($2::text IS NULL OR wr.status = $2)
     ORDER BY wr.created_at DESC
     LIMIT $3`,
    [userId || null, status || null, limit]
  );
  return result.rows.map(mapRequest);
}

async function reviewWithdrawal(pool, withdrawalId, actorId, decision, note) {
  if (!["APPROVED", "REJECTED"].includes(decision)) {
    throw new WithdrawalError(
      "Invalid withdrawal decision.",
      400,
      "INVALID_DECISION"
    );
  }
  const reviewNote = cleanText(note, 500);
  if (decision === "REJECTED" && !reviewNote) {
    throw new WithdrawalError(
      "A reason is required when rejecting a withdrawal.",
      400,
      "REJECTION_REASON_REQUIRED"
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT wr.*, t.reference, t.status AS transaction_status
       FROM withdrawal_requests wr
       JOIN transactions t ON t.id = wr.transaction_id
       WHERE wr.id = $1
       FOR UPDATE OF wr, t`,
      [withdrawalId]
    );
    if (!result.rows.length) {
      throw new WithdrawalError(
        "Withdrawal request not found.",
        404,
        "WITHDRAWAL_NOT_FOUND"
      );
    }
    const withdrawal = result.rows[0];
    if (withdrawal.status !== "PENDING") {
      throw new WithdrawalError(
        "Withdrawal request has already been reviewed.",
        409,
        "WITHDRAWAL_ALREADY_REVIEWED"
      );
    }
    if (withdrawal.transaction_status !== "PENDING") {
      throw new WithdrawalError(
        "Withdrawal transaction is not pending.",
        409,
        "WITHDRAWAL_TRANSACTION_NOT_PENDING"
      );
    }

    if (decision === "REJECTED") {
      const totalDebit =
        toSafeInteger(withdrawal.amount_kobo, "Withdrawal amount") +
        toSafeInteger(withdrawal.fee_kobo, "Withdrawal fee");
      if (!Number.isSafeInteger(totalDebit)) {
        throw new WithdrawalError(
          "Withdrawal amount exceeds supported limits.",
          500,
          "WITHDRAWAL_AMOUNT_UNSAFE"
        );
      }
      const wallet = await client.query(
        `SELECT id FROM wallets WHERE user_id = $1 FOR UPDATE`,
        [withdrawal.user_id]
      );
      if (!wallet.rows.length) {
        throw new WithdrawalError(
          "Customer wallet not found.",
          404,
          "WALLET_NOT_FOUND"
        );
      }
      await client.query(
        `UPDATE wallets
         SET balance_kobo = balance_kobo + $1, updated_at = NOW()
         WHERE id = $2`,
        [totalDebit, wallet.rows[0].id]
      );
      await client.query(
        `INSERT INTO ledger_entries
         (transaction_id, account_code, entry_type, amount_kobo)
         VALUES
         ($1, 'WITHDRAWAL_PAYABLE', 'DEBIT', $2),
         ($1, 'WITHDRAWAL_FEE_REVENUE', 'DEBIT', $3),
         ($1, 'CUSTOMER_WALLET_LIABILITY', 'CREDIT', $4)`,
        [
          withdrawal.transaction_id,
          withdrawal.amount_kobo,
          withdrawal.fee_kobo,
          totalDebit
        ]
      );
      await client.query(
        `UPDATE transactions
         SET status = 'FAILED',
             updated_at = NOW(),
             metadata = metadata || $2::jsonb
         WHERE id = $1`,
        [
          withdrawal.transaction_id,
          JSON.stringify({ withdrawal_rejected: true })
        ]
      );
    } else {
      await client.query(
        `UPDATE transactions
         SET metadata = metadata || $2::jsonb,
             updated_at = NOW()
         WHERE id = $1`,
        [
          withdrawal.transaction_id,
          JSON.stringify({ payout_status: "MANUAL_PAYOUT_REQUIRED" })
        ]
      );
    }

    const updated = await client.query(
      `UPDATE withdrawal_requests
       SET status = $1,
           reviewed_by = $2,
           reviewed_at = NOW(),
           review_note = $3,
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [decision, actorId, reviewNote || null, withdrawalId]
    );
    await client.query("COMMIT");

    return {
      request: mapRequest({
        ...updated.rows[0],
        reference: withdrawal.reference
      }),
      manual_payout_required: decision === "APPROVED"
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  MIN_WITHDRAWAL_KOBO,
  WITHDRAWAL_FEE_KOBO,
  WithdrawalError,
  createWithdrawal,
  listWithdrawals,
  reviewWithdrawal,
  toSafeInteger
};
