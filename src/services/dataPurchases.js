const crypto = require("node:crypto");
const { verifyPinWithLock } = require("./accountSecurity");

class DataPurchaseError extends Error {
  constructor(message, status = 400, code = "DATA_PURCHASE_ERROR") {
    super(message);
    this.name = "DataPurchaseError";
    this.status = status;
    this.code = code;
  }
}

function normalizeSupplierStatus(response) {
  const body = response?.data ?? response;
  const status = String(body?.status ?? body?.state ?? "")
    .trim()
    .toUpperCase();

  if (["SUCCESS", "SUCCESSFUL", "COMPLETED", "COMPLETE"].includes(status)) {
    return "SUCCESSFUL";
  }
  if (["FAILED", "FAILURE", "DECLINED", "REJECTED"].includes(status)) {
    return "FAILED";
  }
  return "PENDING";
}

function requestMetadata(payload, amountKobo) {
  return {
    phone: String(payload.phone),
    plan_id: String(payload.plan_id),
    network: String(payload.network).toLowerCase(),
    amount_kobo: amountKobo
  };
}

function sameRequest(metadata, request) {
  return String(metadata?.phone || "") === request.phone &&
    String(metadata?.plan_id || "") === request.plan_id &&
    String(metadata?.network || "").toLowerCase() === request.network &&
    Number(metadata?.amount_kobo) === request.amount_kobo;
}

async function submitDataPurchase(
  pool,
  { userId, payload, idempotencyKey, purchaseProvider }
) {
  const requestKey = String(idempotencyKey || "").trim();
  if (requestKey.length < 8 || requestKey.length > 120) {
    throw new DataPurchaseError(
      "A valid Idempotency-Key header is required.",
      400,
      "INVALID_IDEMPOTENCY_KEY"
    );
  }

  const amountKobo = Number(payload.amount_kobo);
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new DataPurchaseError("Invalid data purchase amount.", 400, "INVALID_AMOUNT");
  }
  const request = requestMetadata(payload, amountKobo);
  const client = await pool.connect();
  let finished = false;
  let transaction;

  try {
    await client.query("BEGIN");

    const duplicate = await client.query(
      `SELECT id, reference, status, amount_kobo, metadata
       FROM transactions
       WHERE user_id = $1 AND idempotency_key = $2
         AND type = 'DATA_PURCHASE'
       FOR UPDATE`,
      [userId, requestKey]
    );
    if (duplicate.rows.length) {
      const existing = duplicate.rows[0];
      if (!sameRequest(existing.metadata, request)) {
        throw new DataPurchaseError(
          "This Idempotency-Key was already used for another purchase.",
          409,
          "IDEMPOTENCY_CONFLICT"
        );
      }
      await client.query("COMMIT");
      finished = true;
      return {
        duplicate: true,
        reference: existing.reference,
        status: existing.status,
        amount_kobo: Number(existing.amount_kobo)
      };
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
      throw new DataPurchaseError("Wallet not found.", 404, "WALLET_NOT_FOUND");
    }
    const wallet = walletResult.rows[0];
    if (wallet.role !== "CUSTOMER" || wallet.status !== "ACTIVE") {
      throw new DataPurchaseError(
        "Active customer account required.",
        403,
        "PURCHASE_NOT_ALLOWED"
      );
    }
    if (Number(wallet.balance_kobo) < amountKobo) {
      throw new DataPurchaseError(
        "Insufficient wallet balance.",
        400,
        "INSUFFICIENT_BALANCE"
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
      finished = true;
      throw new DataPurchaseError(
        pin.code === "PIN_LOCKED"
          ? "Transaction PIN is temporarily locked."
          : "A valid transaction PIN is required.",
        403,
        pin.code === "PIN_LOCKED" ? "PIN_LOCKED" : "INVALID_TRANSACTION_PIN"
      );
    }

    const reference = `DT${crypto.randomUUID().replace(/-/g, "")}`;
    const result = await client.query(
      `INSERT INTO transactions
       (user_id, reference, type, amount_kobo, status, provider, description,
        idempotency_key, metadata)
       VALUES ($1, $2, 'DATA_PURCHASE', $3, 'PENDING', 'MELE',
               'Mobile data purchase', $4, $5::jsonb)
       RETURNING id, reference, status, amount_kobo, metadata`,
      [userId, reference, amountKobo, requestKey, JSON.stringify(request)]
    );
    transaction = result.rows[0];

    await client.query(
      `UPDATE wallets
       SET balance_kobo = balance_kobo - $1, updated_at = NOW()
       WHERE id = $2`,
      [amountKobo, wallet.id]
    );
    await client.query(
      `INSERT INTO ledger_entries
       (transaction_id, account_code, entry_type, amount_kobo)
       VALUES
       ($1, 'CUSTOMER_WALLET_LIABILITY', 'DEBIT', $2),
       ($1, 'DATA_PURCHASE_CLEARING', 'CREDIT', $2)`,
      [transaction.id, amountKobo]
    );
    await client.query("COMMIT");
    finished = true;
  } catch (error) {
    if (!finished) await client.query("ROLLBACK");
    if (error.code === "23505") {
      const existing = await pool.query(
        `SELECT reference, status, amount_kobo, metadata
         FROM transactions
         WHERE user_id = $1 AND idempotency_key = $2
           AND type = 'DATA_PURCHASE'`,
        [userId, requestKey]
      );
      if (existing.rows.length && sameRequest(existing.rows[0].metadata, request)) {
        return {
          duplicate: true,
          reference: existing.rows[0].reference,
          status: existing.rows[0].status,
          amount_kobo: Number(existing.rows[0].amount_kobo)
        };
      }
      throw new DataPurchaseError(
        "This Idempotency-Key was already used for another purchase.",
        409,
        "IDEMPOTENCY_CONFLICT"
      );
    }
    throw error;
  } finally {
    client.release();
  }

  if (!transaction) {
    throw new Error("DATA_PURCHASE_TRANSACTION_NOT_CREATED");
  }

  try {
    const supplierResponse = await purchaseProvider({
      phone: request.phone,
      plan: request.plan_id,
      network: request.network,
      requestId: transaction.reference
    });
    const supplierStatus = normalizeSupplierStatus(supplierResponse);
    if (supplierStatus !== "PENDING") {
      await settleDataPurchase(pool, transaction.reference, supplierStatus, supplierResponse);
    }
    return {
      duplicate: false,
      reference: transaction.reference,
      status: supplierStatus,
      amount_kobo: amountKobo
    };
  } catch (error) {
    console.error("MELE data purchase request failed:", error.code || "MELE_ERROR");
    return {
      duplicate: false,
      reference: transaction.reference,
      status: "PENDING",
      amount_kobo: amountKobo
    };
  }
}

async function settleDataPurchase(pool, reference, status, supplierResponse) {
  if (!["SUCCESSFUL", "FAILED"].includes(status)) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, user_id, amount_kobo, status
       FROM transactions
       WHERE reference = $1 AND type = 'DATA_PURCHASE'
       FOR UPDATE`,
      [reference]
    );
    if (!result.rows.length || result.rows[0].status !== "PENDING") {
      await client.query("COMMIT");
      return;
    }
    const transaction = result.rows[0];
    const providerReference = supplierResponse?.data?.reference ??
      supplierResponse?.reference ??
      supplierResponse?.data?.transaction_id ??
      null;

    if (status === "FAILED") {
      const wallet = await client.query(
        "SELECT id FROM wallets WHERE user_id = $1 FOR UPDATE",
        [transaction.user_id]
      );
      if (!wallet.rows.length) throw new Error("CUSTOMER_WALLET_NOT_FOUND");
      await client.query(
        `UPDATE wallets
         SET balance_kobo = balance_kobo + $1, updated_at = NOW()
         WHERE id = $2`,
        [transaction.amount_kobo, wallet.rows[0].id]
      );
      await client.query(
        `INSERT INTO ledger_entries
         (transaction_id, account_code, entry_type, amount_kobo)
         VALUES
         ($1, 'DATA_PURCHASE_CLEARING', 'DEBIT', $2),
         ($1, 'CUSTOMER_WALLET_LIABILITY', 'CREDIT', $2)`,
        [transaction.id, transaction.amount_kobo]
      );
    }
    await client.query(
      `UPDATE transactions
       SET status = $2, provider_reference = COALESCE($3, provider_reference),
           updated_at = NOW()
       WHERE id = $1 AND status = 'PENDING'`,
      [transaction.id, status, providerReference]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  DataPurchaseError,
  normalizeSupplierStatus,
  submitDataPurchase,
  settleDataPurchase
};
