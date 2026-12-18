const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  DataPricingError,
  calculateQuote,
  getDataProfitRates,
  updateDataProfitRate
} = require("../src/services/dataPricing");

const rates = {
  mtn: 10,
  airtel: 10,
  glo: 12,
  "9mobile": 12
};

test("data quote uses the saved network margin with exact kobo rounding", () => {
  const quote = calculateQuote({
    plan_id: "plan-1",
    plan_name: "Test plan",
    network: "mtn",
    supplier_price_kobo: 101
  }, rates);

  assert.equal(quote.selling_price_kobo, 112);
  assert.equal(quote.company_profit_kobo, 11);
});

test("invalid or unsafe data plan prices are not quoted", () => {
  assert.equal(
    calculateQuote({
      plan_id: "plan-1",
      plan_name: "Test plan",
      network: "mtn",
      supplier_price_kobo: Number.MAX_SAFE_INTEGER
    }, { ...rates, mtn: 100 }),
    null
  );
});

test("data rates fail closed when any network rate is missing", async () => {
  await assert.rejects(
    getDataProfitRates({
      query: async () => ({
        rows: [
          { network: "mtn", profit_percent: 10 },
          { network: "airtel", profit_percent: 10 },
          { network: "glo", profit_percent: 12 }
        ]
      })
    }),
    (error) => error instanceof DataPricingError &&
      error.code === "DATA_PRICING_ERROR"
  );
});

test("CEO rate updates use validated parameterized values", async () => {
  let call;
  const rate = await updateDataProfitRate(
    {
      query: async (sql, params) => {
        call = { sql, params };
        return {
          rows: [{
            network: "glo",
            profit_percent: 15,
            updated_by: "ceo-id",
            updated_at: new Date()
          }]
        };
      }
    },
    "ceo-id",
    "glo",
    15
  );

  assert.deepEqual(call.params, [15, "ceo-id", "glo"]);
  assert.equal(rate.profit_percent, 15);
});

test("CEO rate updates reject non-integer or out-of-range values", async () => {
  await assert.rejects(
    updateDataProfitRate({}, "ceo-id", "mtn", 10.5),
    (error) => error instanceof DataPricingError &&
      error.code === "INVALID_PROFIT_PERCENT"
  );
});
