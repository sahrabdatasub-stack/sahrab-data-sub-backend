const express = require("express");
const pool = require("../config/database");
const requireCeo = require("../middleware/requireCeo");
const { getCeoRevenueReport } = require("../services/ceoRevenue");
const { getCeoDashboard } = require("../services/ceoDashboard");
const { getWalletBalance } = require("../services/meleData");
const {
  RefundError,
  refundSuccessfulDataPurchase
} = require("../services/ceoRefunds");
const {
  DataPricingError,
  getDataProfitRates,
  updateDataProfitRate
} = require("../services/dataPricing");
const {
  WithdrawalError,
  listWithdrawals,
  reviewWithdrawal
} = require("../services/withdrawals");
const {
  dispatchNotification,
  dispatchDashboardUpdate,
  formatNairaFromKobo
} = require("../services/notifications");

const router = express.Router();
router.use(requireCeo);

router.get("/dashboard", async (req, res) => {
  try {
    const dashboard = await getCeoDashboard(pool);
    return res.json({
      success: true,
      ceo: {
        full_name: req.user.full_name,
        email: req.user.email
      },
      dashboard
    });
  } catch (error) {
    console.error("CEO dashboard error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve CEO dashboard."
    });
  }
});

router.get("/revenue", async (req, res) => {
  try {
    const report = await getCeoRevenueReport(pool);
    return res.json({ success: true, report });
  } catch (error) {
    console.error("CEO revenue report error:", error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve company revenue report."
    });
  }
});

router.get("/mele-wallet", async (req, res) => {
  try {
    const wallet = await getWalletBalance();
    return res.json({ success: true, wallet });
  } catch (error) {
    console.error("MELE wallet balance error:", error.code || error.message);
    return res.status(error.status || 502).json({
      success: false,
      code: error.code || "MELE_WALLET_UNAVAILABLE",
      message: error.message
    });
  }
});

router.get("/withdrawals", async (req, res) => {
  const status = req.query.status
    ? String(req.query.status).trim().toUpperCase()
    : null;
  if (status && !["PENDING", "APPROVED", "REJECTED"].includes(status)) {
    return res.status(400).json({
      success: false,
      message: "Invalid withdrawal status filter."
    });
  }

  try {
    const withdrawals = await listWithdrawals(pool, { status });
    return res.json({
      success: true,
      count: withdrawals.length,
      withdrawals
    });
  } catch (error) {
    console.error("CEO withdrawal list failed:", error.code || "WITHDRAWAL_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve withdrawal requests."
    });
  }
});

router.get("/data-rates", async (req, res) => {
  try {
    const rates = await getDataProfitRates(pool);
    return res.json({ success: true, rates });
  } catch (error) {
    console.error("CEO data rates fetch failed:", error.code || "DATA_PRICING_ERROR");
    return res.status(error.status || 500).json({
      success: false,
      message: error instanceof DataPricingError
        ? error.message
        : "Unable to retrieve data rates."
    });
  }
});

router.put("/data-rates/:network", async (req, res) => {
  if (!Number.isInteger(req.body.profit_percent)) {
    return res.status(400).json({
      success: false,
      message: "Profit percentage must be an integer from 0 to 100."
    });
  }
  try {
    const rate = await updateDataProfitRate(
      pool,
      req.user.id,
      req.params.network,
      req.body.profit_percent
    );
    return res.json({
      success: true,
      message: "Data profit rate updated.",
      rate
    });
  } catch (error) {
    if (error instanceof DataPricingError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("CEO data rate update failed:", error.code || "DATA_PRICING_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to update data rate."
    });
  }
});

async function reviewCeoWithdrawal(req, res, decision) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid withdrawal request ID."
    });
  }

  try {
    const result = await reviewWithdrawal(
      pool,
      req.params.id,
      req.user.id,
      decision,
      req.body.note
    );
    dispatchNotification(
      pool,
      result.request.user_id,
      "withdrawals",
      decision === "APPROVED" ? "Withdrawal approved" : "Withdrawal rejected",
      decision === "APPROVED"
        ? `Withdrawal ${formatNairaFromKobo(result.request.amount_kobo)} approved`
        : `Withdrawal ${formatNairaFromKobo(result.request.amount_kobo)} rejected`,
      {
        type: decision === "APPROVED"
          ? "WITHDRAWAL_APPROVED"
          : "WITHDRAWAL_REJECTED",
        withdrawal_id: result.request.id
      }
    );
    dispatchDashboardUpdate(pool, result.request.user_id, {
      type: "DASHBOARD_UPDATE",
      event: `WITHDRAWAL_${decision}`,
      withdrawal_id: result.request.id
    });
    return res.json({
      success: true,
      message: decision === "APPROVED"
        ? "Withdrawal approved. Complete the bank transfer manually."
        : "Withdrawal rejected and funds returned to the wallet.",
      ...result
    });
  } catch (error) {
    if (error instanceof WithdrawalError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("CEO withdrawal review failed:", error.code || "WITHDRAWAL_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to review withdrawal request."
    });
  }
}

router.post("/withdrawals/:id/approve", (req, res) =>
  reviewCeoWithdrawal(req, res, "APPROVED")
);

router.post("/withdrawals/:id/reject", (req, res) =>
  reviewCeoWithdrawal(req, res, "REJECTED")
);

router.post("/transactions/:id/refund", async (req, res) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(req.params.id)) {
    return res.status(400).json({
      success: false,
      message: "Invalid transaction ID."
    });
  }
  try {
    const refund = await refundSuccessfulDataPurchase(
      pool,
      req.params.id,
      req.user.id,
      req.body.reason
    );
    return res.json({
      success: true,
      message: "Transaction refunded to the customer's wallet.",
      refund
    });
  } catch (error) {
    if (error instanceof RefundError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("CEO transaction refund failed:", error.code || "REFUND_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to refund transaction."
    });
  }
});

module.exports = router;
