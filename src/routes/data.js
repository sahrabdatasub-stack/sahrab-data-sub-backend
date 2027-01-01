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
  normalizeNetwork,
  purchaseData,
  getDataStatus
} = require("../services/meleData");
const {
  DataPurchaseError,
  submitDataPurchase,
  settleDataPurchase
} = require("../services/dataPurchases");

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

router.post("/purchase", authenticateToken, async (req, res) => {
  if (String(process.env.DATA_PURCHASES_ENABLED || "").toLowerCase() !== "true") {
    return res.status(503).json({
      success: false,
      code: "PURCHASES_DISABLED",
      message: "Data purchases are disabled."
    });
  }

  const phone = String(req.body?.phone || "").trim();
  const planId = String(req.body?.plan_id ?? req.body?.plan ?? "").trim();
  const network = normalizeNetwork(req.body?.network);
  if (!/^0[789][01]\d{8}$/.test(phone) || !/^\d+$/.test(planId) || !network) {
    return res.status(400).json({
      success: false,
      code: "INVALID_PURCHASE_REQUEST",
      message: "Valid phone, numeric plan ID, and network are required."
    });
  }

  try {
    const [plans, rates] = await Promise.all([
      getDataPlans(network),
      getDataProfitRates(pool)
    ]);
    const plan = plans.find((item) => String(item.plan_id) === planId);
    const quote = plan && calculateQuote(plan, rates);
    if (!quote) {
      return res.status(404).json({
        success: false,
        code: "DATA_PLAN_UNAVAILABLE",
        message: "Data plan unavailable."
      });
    }

    const result = await submitDataPurchase(pool, {
      userId: req.user.id,
      idempotencyKey: req.headers["idempotency-key"],
      payload: {
        phone,
        plan_id: planId,
        network,
        amount_kobo: quote.selling_price_kobo,
        transaction_pin: req.body?.transaction_pin
      },
      purchaseProvider: ({ phone: destination, plan: supplierPlan, network: carrier, requestId }) =>
        purchaseData({
          phone: destination,
          plan: supplierPlan,
          network: carrier,
          requestId
        })
    });
    return res.status(result.status === "PENDING" ? 202 : 200).json({
      success: true,
      reference: result.reference,
      status: result.status,
      amount_naira: result.amount_kobo / 100,
      duplicate: result.duplicate
    });
  } catch (error) {
    if (error instanceof DataPurchaseError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    console.error("Data purchase error:", error.code || error.message);
    return res.status(502).json({
      success: false,
      message: "Unable to process data purchase."
    });
  }
});

router.get("/status/:reference", authenticateToken, async (req, res) => {
  const reference = String(req.params.reference || "").trim();
  if (!reference || reference.length > 120) {
    return res.status(400).json({
      success: false,
      message: "Valid transaction reference is required."
    });
  }

  try {
    let result = await pool.query(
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

    if (result.rows[0].status === "PENDING") {
      try {
        const supplierResult = await getDataStatus(reference);
        const body = supplierResult?.data ?? supplierResult;
        const supplierStatus = String(body?.status ?? body?.state ?? "")
          .trim()
          .toUpperCase();
        if (["SUCCESS", "SUCCESSFUL", "COMPLETED", "COMPLETE"].includes(supplierStatus)) {
          await settleDataPurchase(pool, reference, "SUCCESSFUL", supplierResult);
        } else if (["FAILED", "FAILURE", "DECLINED", "REJECTED"].includes(supplierStatus)) {
          await settleDataPurchase(pool, reference, "FAILED", supplierResult);
        }
        result = await pool.query(
          `SELECT reference, amount_kobo, status
           FROM transactions
           WHERE reference = $1 AND user_id = $2 AND type = 'DATA_PURCHASE'`,
          [reference, req.user.id]
        );
      } catch (error) {
        console.error("MELE data status poll failed:", error.code || "MELE_ERROR");
      }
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
