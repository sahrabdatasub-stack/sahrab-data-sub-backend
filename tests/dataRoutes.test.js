const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const pricingPath = require.resolve("../src/services/dataPricing");
const melePath = require.resolve("../src/services/meleData");
const purchasesPath = require.resolve("../src/services/dataPurchases");
const routePath = require.resolve("../src/routes/data");
let databaseQuery = async () => ({ rows: [] });
let dataStatusPolls = 0;
let settledStatus;
const previousModules = new Map(
  [databasePath, authPath, pricingPath, melePath, purchasesPath, routePath].map((path) => [
    path,
    require.cache[path]
  ])
);
let server;
const originalPurchaseSwitch = process.env.DATA_PURCHASES_ENABLED;

before(async () => {
  delete process.env.DATA_PURCHASES_ENABLED;
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: { query: (...args) => databaseQuery(...args) }
  };
  require.cache[authPath] = {
    id: authPath,
    filename: authPath,
    loaded: true,
    exports: (req, res, next) => {
      req.user = { id: "customer-id" };
      next();
    }
  };
  require.cache[pricingPath] = {
    id: pricingPath,
    filename: pricingPath,
    loaded: true,
    exports: {
      calculateQuote: () => null,
      getDataProfitRates: async () => ({}),
      DataPricingError: class DataPricingError extends Error {}
    }
  };
  require.cache[melePath] = {
    id: melePath,
    filename: melePath,
    loaded: true,
    exports: {
      getPlans: async () => [],
      getDataPlans: async () => [],
      normalizeNetwork: () => null,
      getDataStatus: async () => {
        dataStatusPolls += 1;
        return { data: { status: "completed" } };
      }
    }
  };
  require.cache[purchasesPath] = {
    id: purchasesPath,
    filename: purchasesPath,
    loaded: true,
    exports: {
      DataPurchaseError: class DataPurchaseError extends Error {},
      submitDataPurchase: async () => {},
      settleDataPurchase: async (_pool, _reference, status) => {
        settledStatus = status;
      }
    }
  };
  delete require.cache[routePath];

  const app = express();
  app.use(express.json());
  app.use("/data", require(routePath));
  server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (originalPurchaseSwitch === undefined) {
    delete process.env.DATA_PURCHASES_ENABLED;
  } else {
    process.env.DATA_PURCHASES_ENABLED = originalPurchaseSwitch;
  }
  for (const [path, cached] of previousModules) {
    if (cached) require.cache[path] = cached;
    else delete require.cache[path];
  }
});

test("the public MELE catalog endpoint returns an empty list when unavailable", async () => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/data/plans`
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, plans: [] });
});

test("data purchases are disabled by default", async () => {
  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/data/purchase`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan_id: "1" })
    }
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, "PURCHASES_DISABLED");
});

test("pending purchase status polls MELE and settles a confirmed result", async () => {
  dataStatusPolls = 0;
  settledStatus = undefined;
  let databaseReads = 0;
  databaseQuery = async () => {
    databaseReads += 1;
    return {
      rows: [{
        reference: "purchase-reference",
        amount_kobo: "50000",
        status: databaseReads === 1 ? "PENDING" : settledStatus
      }]
    };
  };

  const response = await fetch(
    `http://127.0.0.1:${server.address().port}/data/status/purchase-reference`
  );
  assert.equal(response.status, 200);
  assert.equal(dataStatusPolls, 1);
  assert.equal(settledStatus, "SUCCESSFUL");
  assert.equal((await response.json()).status, "SUCCESSFUL");
});
