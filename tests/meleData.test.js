const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");

const meleData = require("../src/services/meleData");

const originalApiKey = process.env.MELE_API_KEY;
const originalLegacyApiKey = process.env.MELE_DATA_API_KEY;

afterEach(() => {
  if (originalApiKey === undefined) {
    delete process.env.MELE_API_KEY;
  } else {
    process.env.MELE_API_KEY = originalApiKey;
  }
  if (originalLegacyApiKey === undefined) {
    delete process.env.MELE_DATA_API_KEY;
  } else {
    process.env.MELE_DATA_API_KEY = originalLegacyApiKey;
  }
});

test("catalog requests normalize networks and parse catalog prices", async () => {
  process.env.MELE_DATA_API_KEY = "unit-test-key";
  let requestUrl;
  let requestOptions;

  const plans = await meleData.getDataPlans("Etisalat", async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(JSON.stringify({
      data: [{
        id: 17,
        network: "9mobile",
        name: "Test plan",
        price: "100.25",
        size: "1 GB"
      }]
    }), { status: 200 });
  });

  console.log("MELE raw first plan object shape (test fixture):", JSON.stringify(Object.keys({
    id: 17,
    network: "9mobile",
    name: "Test plan",
    price: "100.25",
    size: "1 GB"
  })));
  assert.equal(
    requestUrl,
    "https://api.meledata.ng/api/v1/developer/data/plans?network=9mobile"
  );
  assert.equal(requestOptions.method, "GET");
  assert.equal(requestOptions.headers.Authorization, "Bearer unit-test-key");
  assert.deepEqual(plans[0], {
    plan_id: "17",
    plan_name: "Test plan",
    network: "9mobile",
    data_size: "1 GB",
    validity: null,
    supplier_price_naira: 100.25,
    supplier_price_kobo: 10025
  });
});

test("purchase requests normalize network and send the request reference", async () => {
  process.env.MELE_DATA_API_KEY = "unit-test-key";
  let requestUrl;
  let requestOptions;

  await meleData.purchaseData({
    phone: "08030000000",
    plan: "42",
    network: "Etisalat",
    requestId: "local-reference"
  }, async (url, options) => {
    requestUrl = url;
    requestOptions = options;
    return new Response(JSON.stringify({ status: "pending" }), {
      status: 200
    });
  });

  assert.equal(
    requestUrl,
    "https://api.meledata.ng/api/v1/developer/data"
  );
  assert.equal(requestOptions.method, "POST");
  assert.deepEqual(JSON.parse(requestOptions.body), {
    phone: "08030000000",
    plan: 42,
    network: "9MOBILE",
    "request-id": "local-reference"
  });
  assert.ok(requestOptions.signal instanceof AbortSignal);
});

test("status lookup rejects a missing supplier reference before fetching", async () => {
  process.env.MELE_DATA_API_KEY = "unit-test-key";

  await assert.rejects(
    meleData.getDataStatus("", async () => {
      assert.fail("fetch must not run without a supplier reference");
    }),
    { code: "INVALID_REFERENCE", status: 400 }
  );
});

test("malformed catalogs and supplier errors are reported as MELE errors", async () => {
  process.env.MELE_DATA_API_KEY = "unit-test-key";

  await assert.rejects(
    meleData.getDataPlans(undefined, async () => new Response(
      JSON.stringify({ data: { plans: "invalid" } }),
      { status: 200 }
    )),
    { code: "INVALID_MELE_CATALOG" }
  );

  await assert.rejects(
    meleData.getDataPlans(undefined, async () => new Response(
      JSON.stringify({ message: "private provider detail" }),
      { status: 503 }
    )),
    { code: "MELE_REQUEST_FAILED", status: 502 }
  );
});

test("network timeouts and missing API keys fail without leaking provider details", async () => {
  process.env.MELE_DATA_API_KEY = "unit-test-key";
  const timeout = new Error("timeout");
  timeout.name = "AbortError";

  await assert.rejects(
    meleData.getDataPlans(undefined, async () => {
      throw timeout;
    }),
    { code: "MELE_NETWORK_ERROR", status: 502 }
  );

  delete process.env.MELE_DATA_API_KEY;
  await assert.rejects(
    meleData.getDataPlans(undefined, async () => {
      assert.fail("fetch must not run without an API key");
    }),
    { code: "MELE_DATA_NOT_CONFIGURED", status: 503 }
  );
});

test("the public MELE settings and aliases drive catalog requests", async () => {
  const names = ["MELE_BASE_URL", "MELE_API_KEY", "MELE_SECRET"];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]])
  );
  try {
    process.env.MELE_BASE_URL = "https://mele.example/api/";
    process.env.MELE_API_KEY = "new-api-key";
    process.env.MELE_SECRET = "new-api-secret";

    let requestUrl;
    let requestOptions;
    const plans = await meleData.getPlans(undefined, async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    assert.equal(
      requestUrl,
      "https://mele.example/api/api/v1/developer/data/plans"
    );
    assert.equal(requestOptions.headers.Authorization, "Bearer new-api-key");
    assert.equal(requestOptions.headers["X-API-Secret"], "new-api-secret");
    assert.deepEqual(plans, []);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("getPlans returns an empty catalog when MELE is unavailable", async () => {
  const previous = process.env.MELE_API_KEY;
  try {
    process.env.MELE_API_KEY = "unit-test-key";
    assert.deepEqual(
      await meleData.getPlans(undefined, async () => {
        throw new Error("provider unavailable");
      }),
      []
    );
  } finally {
    if (previous === undefined) delete process.env.MELE_API_KEY;
    else process.env.MELE_API_KEY = previous;
  }
});

test("airtime purchases use MELE and the supplied request reference", async () => {
  const names = ["MELE_BASE_URL", "MELE_API_KEY", "MELE_SECRET"];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]])
  );
  try {
    process.env.MELE_BASE_URL = "https://mele.example/api";
    process.env.MELE_API_KEY = "airtime-key";
    process.env.MELE_SECRET = "airtime-secret";
    let requestUrl;
    let requestOptions;

    await meleData.buyAirtime({
      phone: "08030000000",
      network: "MTN",
      amount: 500,
      requestId: "airtime-reference"
    }, async (url, options) => {
      requestUrl = url;
      requestOptions = options;
      return new Response(JSON.stringify({ status: "pending" }), {
        status: 200
      });
    });

    assert.equal(
      requestUrl,
      "https://mele.example/api/api/v1/developer/airtime"
    );
    assert.equal(requestOptions.method, "POST");
    assert.equal(requestOptions.headers.Authorization, "Bearer airtime-key");
    assert.equal(requestOptions.headers["X-API-Secret"], "airtime-secret");
    assert.deepEqual(JSON.parse(requestOptions.body), {
      phone: "08030000000",
      network: "MTN",
      amount: 500,
      "request-id": "airtime-reference"
    });
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("getBalance reads the MELE wallet endpoint", async () => {
  const names = ["MELE_BASE_URL", "MELE_API_KEY"];
  const previous = Object.fromEntries(
    names.map((name) => [name, process.env[name]])
  );
  try {
    process.env.MELE_BASE_URL = "https://mele.example/api";
    process.env.MELE_API_KEY = "balance-key";
    let requestUrl;
    const balance = await meleData.getBalance(async (url, options) => {
      requestUrl = url;
      assert.equal(options.method, "GET");
      return new Response(JSON.stringify({
        data: { balance: "1250.50", currency: "NGN" }
      }), { status: 200 });
    });
    assert.equal(
      requestUrl,
      "https://mele.example/api/api/v1/developer/user"
    );
    assert.deepEqual(balance, { balance: 1250.5, currency: "NGN" });
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("MELE_API_KEY takes precedence and the legacy alias remains a fallback", async () => {
  process.env.MELE_API_KEY = "preferred-key";
  process.env.MELE_DATA_API_KEY = "legacy-key";
  let authorization;
  await meleData.getDataPlans(undefined, async (_url, options) => {
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });
  assert.equal(authorization, "Bearer preferred-key");

  delete process.env.MELE_API_KEY;
  await meleData.getDataPlans(undefined, async (_url, options) => {
    authorization = options.headers.Authorization;
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });
  assert.equal(authorization, "Bearer legacy-key");
});

test("plan parser accepts numeric IDs, network aliases, and amount fields", () => {
  assert.deepEqual(meleData.normalizePlan({
    plan_id: 546,
    network_id: "MTN",
    amount: 500,
    title: "MTN 500MB SME"
  }), {
    plan_id: "546",
    plan_name: "MTN 500MB SME",
    network: "mtn",
    data_size: null,
    validity: null,
    supplier_price_naira: 500,
    supplier_price_kobo: 50000
  });
});
