const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");

const databasePath = require.resolve("../src/config/database");
const authPath = require.resolve("../src/middleware/auth");
const pricingPath = require.resolve("../src/services/dataPricing");
const melePath = require.resolve("../src/services/meleData");
const routePath = require.resolve("../src/routes/data");
const previousModules = new Map(
  [databasePath, authPath, pricingPath, melePath, routePath].map((path) => [
    path,
    require.cache[path]
  ])
);
let server;

before(async () => {
  require.cache[databasePath] = {
    id: databasePath,
    filename: databasePath,
    loaded: true,
    exports: { query: async () => ({ rows: [] }) }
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
      normalizeNetwork: () => null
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
  await new Promise((resolve) => server.close(resolve));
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

test("data purchases remain disabled until the MELE contract is verified", async () => {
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
