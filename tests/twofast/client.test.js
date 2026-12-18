const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");

process.env.TWOFAST_API_KEY = "test-key";

const client = require("../../src/services/twofast/client");

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

test("submitA2C sends the conversion payload to 2FAST", async () => {
  global.fetch = async (url, options) => {
    assert.match(url, /Airtime-To-Cash$/);
    assert.equal(options.method, "POST");
    assert.match(options.headers.Authorization, /^Bearer /);
    assert.deepEqual(JSON.parse(options.body), {
      network: 1,
      step: 1,
      phone_number: "08030000000"
    });

    return new Response(JSON.stringify({
      status: "success",
      identifier: "TEST-SESSION"
    }), { status: 200 });
  };

  const result = await client.submitA2C({
    network: 1,
    step: 1,
    phone_number: "08030000000"
  });

  assert.equal(result.identifier, "TEST-SESSION");
});

test("checkA2CStatus requires a reference", async () => {
  assert.throws(() => client.checkA2CStatus(""), /reference is required/);
});

test("provider timeouts are returned as a safe 2FAST error", async () => {
  global.fetch = async () => {
    const error = new Error("internal timeout detail");
    error.name = "AbortError";
    throw error;
  };

  await assert.rejects(
    client.checkA2CStatus("transaction-ref"),
    error => {
      assert.equal(error.name, "TwoFastError");
      assert.equal(error.message, "2FAST request timed out.");
      return true;
    }
  );
});

test("provider errors are safely rejected", async () => {
  global.fetch = async () => new Response(JSON.stringify({
    status: "error",
    message: "Insufficient wallet balance"
  }), { status: 402 });

  await assert.rejects(
    client.checkA2CStatus("transaction-ref"),
    /Insufficient wallet balance/
  );
});
