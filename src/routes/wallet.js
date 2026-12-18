
const express = require("express");
const pool = require("../config/database");
const authenticateToken = require("../middleware/auth");
const {
  WithdrawalError,
  createWithdrawal,
  listWithdrawals
} = require("../services/withdrawals");

const router = express.Router();

// GET AUTHENTICATED USER WALLET
router.get("/", authenticateToken, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, balance_kobo, currency, created_at, updated_at
       FROM wallets
       WHERE user_id = $1`,
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Wallet not found."
      });
    }

    const wallet = result.rows[0];

    return res.json({
      success: true,
      wallet: {
        id: wallet.id,
        balance_kobo: Number(wallet.balance_kobo),
        balance_naira: Number(wallet.balance_kobo) / 100,
        currency: wallet.currency,
        created_at: wallet.created_at,
        updated_at: wallet.updated_at
      }
    });
  } catch (error) {
    console.error("Wallet fetch error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to retrieve wallet."
    });
  }
});

router.post("/withdrawals", authenticateToken, async (req, res) => {
  if (req.user.role !== "CUSTOMER") {
    return res.status(403).json({
      success: false,
      message: "Customer access only."
    });
  }

  try {
    const result = await createWithdrawal(
      pool,
      req.user.id,
      req.body,
      req.headers["idempotency-key"]
    );
    return res.status(result.duplicate ? 200 : 201).json({
      success: true,
      duplicate: result.duplicate,
      message: result.duplicate
        ? "Existing withdrawal request retrieved."
        : "Withdrawal request submitted for CEO review.",
      request: result.request
    });
  } catch (error) {
    if (error instanceof WithdrawalError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("Withdrawal request failed:", error.code || "WITHDRAWAL_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to submit withdrawal request."
    });
  }
});

router.get("/withdrawals", authenticateToken, async (req, res) => {
  if (req.user.role !== "CUSTOMER") {
    return res.status(403).json({
      success: false,
      message: "Customer access only."
    });
  }

  try {
    const requests = await listWithdrawals(pool, { userId: req.user.id });
    return res.json({
      success: true,
      count: requests.length,
      withdrawals: requests
    });
  } catch (error) {
    console.error("Withdrawal history failed:", error.code || "WITHDRAWAL_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve withdrawal requests."
    });
  }
});

module.exports = router;
