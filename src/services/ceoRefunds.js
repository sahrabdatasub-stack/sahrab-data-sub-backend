const crypto = require("node:crypto");

class RefundError extends Error {
  constructor(message, status = 400, code = "REFUND_ERROR") {
    super(message);
    this.name = "RefundError";
    this.status = status;
    this.code = code;
  }
}

async function refundSuccessfulDataPurchase(pool, transactionId, actorId, reason) {
  const normalizedReason = typeof reason === "string" ? reason.trim() : "";
  if (!normalizedReason || normalizedReason.length > 500) {
    throw new RefundError(
      "A refund reason of at most 500 characters is required.",
      400,
      "INVALID_REFUND_REASON"
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const originalResult = await client.query(
      `SELECT id, user_id, reference, type, amount_kobo, status, metadata
       FROM transactions
       WHERE id = $1
       FOR UPDATE`,
      [transactionId]
    );
    if (!originalResult.rows.length) {
      throw new RefundError("Transaction not found.", 404, "TRANSACTION_NOT_FOUND");
    }

    const original = originalResult.rows[0];
    if (original.type !== "DATA_PURCHASE" || original.status !== "SUCCESSFUL") {
      throw new RefundError(
        "Only successful data purchases can be refunded.",
        409,
        "TRANSACTION_NOT_REFUNDABLE"
      );
    }
    if (original.metadata?.refunded === true) {
      throw new RefundError(
        "Transaction has already been refunded.",
        409,
        "TRANSACTION_ALREADY_REFUNDED"
      );
    }

    const existing = await client.query(
      `SELECT id
       FROM transactions
       WHERE refund_of_transaction_id = $1`,
      [original.id]
    );
    if (existing.rows.length) {
      throw new RefundError(
        "Transaction has already been refunded.",
        409,
        "TRANSACTION_ALREADY_REFUNDED"
      );
    }

    const amount = Number(original.amount_kobo);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new RefundError(
        "Transaction amount exceeds supported limits.",
        500,
        "REFUND_AMOUNT_UNSAFE"
      );
    }
    const wallet = await client.query(
      `SELECT id, balance_kobo
       FROM wallets
       WHERE user_id = $1
       FOR UPDATE`,
      [original.user_id]
    );
    if (!wallet.rows.length) {
      throw new RefundError("Customer wallet not found.", 404, "WALLET_NOT_FOUND");
    }
    const balance = Number(wallet.rows[0].balance_kobo);
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(balance + amount)) {
      throw new RefundError(
        "Refund balance exceeds supported limits.",
        500,
        "REFUND_BALANCE_UNSAFE"
      );
    }

    await client.query(
      `UPDATE wallets
       SET balance_kobo = balance_kobo + $1, updated_at = NOW()
       WHERE id = $2`,
      [amount, wallet.rows[0].id]
    );

    const refundReference = `RFD${crypto.randomUUID().replace(/-/g, "")}`;
    const refundResult = await client.query(
      `INSERT INTO transactions
       (user_id, reference, type, amount_kobo, status, provider,
        description, refund_of_transaction_id, metadata)
       VALUES ($1, $2, 'DATA_PURCHASE_REFUND', $3, 'SUCCESSFUL',
               'INTERNAL', $4, $5, $6::jsonb)
       RETURNING id`,
      [
        original.user_id,
        refundReference,
        amount,
        `CEO refund for ${original.reference}`,
        original.id,
        JSON.stringify({
          original_reference: original.reference,
          reason: normalizedReason,
          issued_by: actorId
        })
      ]
    );
    await client.query(
      `INSERT INTO ledger_entries
       (transaction_id, account_code, entry_type, amount_kobo)
       VALUES
       ($1, 'DATA_SALES_CLEARING', 'DEBIT', $2),
       ($1, 'CUSTOMER_WALLET_LIABILITY', 'CREDIT', $2)`,
      [refundResult.rows[0].id, amount]
    );
    await client.query(
      `UPDATE transactions
       SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [
        original.id,
        JSON.stringify({
          refunded: true,
          refund_reference: refundReference,
          refunded_by: actorId,
          refund_reason: normalizedReason
        })
      ]
    );
    await client.query("COMMIT");

    return {
      refund_reference: refundReference,
      amount_kobo: amount,
      status: "SUCCESSFUL"
    };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      throw new RefundError(
        "Transaction has already been refunded.",
        409,
        "TRANSACTION_ALREADY_REFUNDED"
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { RefundError, refundSuccessfulDataPurchase };
