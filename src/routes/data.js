const express = require("express");
const pool = require("../config/database");
const authenticateToken = require("../middleware/auth");
const {
  calculateQuote,
  getDataProfitRates,
  DataPricingError
} = require("../services/dataPricing");
const {
  getPlans,
  getDataPlans,
  normalizeNetwork
} = require("../services/meleData");

const router = express.Router();

router.get("/plans", async (req, res) => {
  const network = req.query.network
    ? normalizeNetwork(req.query.network)
    : null;
  if (req.query.network && !network) {
    return res.status(400).json({
      success: false,
      message: "Unsupported network."
    });
  }

  try {
    const plans = await getPlans(network || undefined);
    if (!plans.length) {
      return res.json({ success: true, plans: [] });
    }

    const rates = await getDataProfitRates(pool);
    const availablePlans = plans
      .filter((plan) => plan.is_active !== false)
      .map((plan) => {
        const quote = calculateQuote(plan, rates);
        if (!quote) return null;
        return {
          plan_id: quote.plan_id,
          plan_name: quote.plan_name,
          network: quote.network,
          supplier_price_naira: quote.supplier_price_kobo / 100,
          selling_price_naira: quote.selling_price_kobo / 100,
          profit_percent: quote.profit_percent,
          currency: "NGN"
        };
      })
      .filter(Boolean);

    return res.json({ success: true, plans: availablePlans });
  } catch (error) {
    console.error("MELE plans error:", error.code || "MELE_ERROR");
    return res.json({ success: true, plans: [] });
  }
});

router.get("/quote/:plan_id", authenticateToken, async (req, res) => {
  const planId = String(req.params.plan_id || "").trim();
  if (!planId || planId.length > 100) {
    return res.status(400).json({
      success: false,
      message: "Valid plan ID is required."
    });
  }

  try {
    const [plans, rates] = await Promise.all([
      getDataPlans(),
      getDataProfitRates(pool)
    ]);
    const plan = plans.find((item) => String(item.plan_id) === planId);
    if (!plan) {
      return res.status(404).json({
        success: false,
        message: "Data plan unavailable."
      });
    }

    const quote = calculateQuote(plan, rates);
    if (!quote) {
      return res.status(422).json({
        success: false,
        message: "This plan is not enabled."
      });
    }
    return res.json({
      success: true,
      quote: {
        ...quote,
        supplier_price_naira: quote.supplier_price_kobo / 100,
        selling_price_naira: quote.selling_price_kobo / 100,
        company_profit_naira: quote.company_profit_kobo / 100,
        currency: "NGN"
      }
    });
  } catch (error) {
    console.error("MELE quote error:", error.code || "MELE_ERROR");
    return res.status(error.status || 502).json({
      success: false,
      message: error instanceof DataPricingError
        ? error.message
        : "Unable to calculate data quote."
    });
  }
});

router.post("/purchase", authenticateToken, (req, res) =>
  res.status(503).json({
    success: false,
    code: "PURCHASES_DISABLED",
    message:
      "Data purchases are disabled until MELE purchase and transaction-status API contracts are verified."
  })
);

router.get("/status/:reference", authenticateToken, async (req, res) => {
  const reference = String(req.params.reference || "").trim();
  if (!reference || reference.length > 120) {
    return res.status(400).json({
      success: false,
      message: "Valid transaction reference is required."
    });
  }

  try {
    const result = await pool.query(
      `SELECT reference, amount_kobo, status
       FROM transactions
       WHERE reference = $1 AND user_id = $2 AND type = 'DATA_PURCHASE'`,
      [reference, req.user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "Data purchase not found."
      });
    }

    const amountKobo = Number(result.rows[0].amount_kobo);
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
      throw new Error("INVALID_TRANSACTION_AMOUNT");
    }
    return res.json({
      success: true,
      reference: result.rows[0].reference,
      status: result.rows[0].status,
      amount_naira: amountKobo / 100
    });
  } catch (error) {
    console.error("Data status error:", error.code || error.message);
    return res.status(500).json({
      success: false,
      message: "Unable to retrieve transaction status."
    });
  }
});

module.exports = router;
