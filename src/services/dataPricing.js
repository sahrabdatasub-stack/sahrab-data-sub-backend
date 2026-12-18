const NETWORKS = Object.freeze(["mtn", "airtel", "glo", "9mobile"]);

class DataPricingError extends Error {
  constructor(message, status = 503, code = "DATA_PRICING_ERROR") {
    super(message);
    this.name = "DataPricingError";
    this.status = status;
    this.code = code;
  }
}

async function getDataProfitRates(pool) {
  const result = await pool.query(
    `SELECT network, profit_percent
     FROM data_profit_rates
     ORDER BY network`
  );
  const rates = {};
  for (const row of result.rows) {
    if (
      !NETWORKS.includes(row.network) ||
      !Number.isInteger(Number(row.profit_percent)) ||
      Number(row.profit_percent) < 0 ||
      Number(row.profit_percent) > 100
    ) {
      throw new DataPricingError("Data pricing configuration is invalid.");
    }
    rates[row.network] = Number(row.profit_percent);
  }
  if (NETWORKS.some((network) => rates[network] === undefined)) {
    throw new DataPricingError("Data pricing configuration is incomplete.");
  }
  return rates;
}

async function updateDataProfitRate(pool, actorId, network, profitPercent) {
  const normalizedNetwork = String(network || "").trim().toLowerCase();
  if (!NETWORKS.includes(normalizedNetwork)) {
    throw new DataPricingError("Unsupported data network.", 400, "INVALID_NETWORK");
  }
  if (
    !Number.isInteger(profitPercent) ||
    profitPercent < 0 ||
    profitPercent > 100
  ) {
    throw new DataPricingError(
      "Profit percentage must be an integer from 0 to 100.",
      400,
      "INVALID_PROFIT_PERCENT"
    );
  }

  const result = await pool.query(
    `UPDATE data_profit_rates
     SET profit_percent = $1,
         updated_by = $2,
         updated_at = NOW()
     WHERE network = $3
     RETURNING network, profit_percent, updated_by, updated_at`,
    [profitPercent, actorId, normalizedNetwork]
  );
  if (!result.rows.length) {
    throw new DataPricingError(
      "Data pricing configuration is incomplete.",
      503,
      "DATA_PRICING_NOT_CONFIGURED"
    );
  }
  return {
    ...result.rows[0],
    profit_percent: Number(result.rows[0].profit_percent)
  };
}

function calculateQuote(plan, rates) {
  const network = String(plan?.network || "").trim().toLowerCase();
  const supplierKobo = Number(plan?.supplier_price_kobo);
  const rate = rates?.[network];

  if (
    !NETWORKS.includes(network) ||
    !Number.isInteger(rate) ||
    rate < 0 ||
    rate > 100 ||
    !Number.isSafeInteger(supplierKobo) ||
    supplierKobo <= 0
  ) {
    return null;
  }

  const sellingKobo = Number(
    (BigInt(supplierKobo) * BigInt(100 + rate) + 99n) / 100n
  );
  if (!Number.isSafeInteger(sellingKobo)) {
    return null;
  }

  return {
    plan_id: String(plan.plan_id),
    plan_name: plan.plan_name,
    network,
    supplier_price_kobo: supplierKobo,
    profit_percent: rate,
    selling_price_kobo: sellingKobo,
    company_profit_kobo: sellingKobo - supplierKobo
  };
}

module.exports = {
  NETWORKS,
  DataPricingError,
  getDataProfitRates,
  updateDataProfitRate,
  calculateQuote
};
