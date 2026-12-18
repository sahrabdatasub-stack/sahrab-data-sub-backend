const { test } = require("node:test");
const assert = require("node:assert/strict");
const { requestPaystack } = require("../src/services/paystack");

test("Paystack requests use the wallet-funding provider credentials", async (t) => {
  const previousSecret = process.env.PAYSTACK_SECRET_KEY;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = previousSecret;
  });
  process.env.PAYSTACK_SECRET_KEY = "test-paystack-key";

  const response = await requestPaystack(
    "/transaction/initialize",
    {
      method: "POST",
      body: { amount: 10000, currency: "NGN" }
    },
    async (url, options) => {
      assert.equal(url, "https://api.paystack.co/transaction/initialize");
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Authorization, "Bearer test-paystack-key");
      assert.deepEqual(JSON.parse(options.body), {
        amount: 10000,
        currency: "NGN"
      });
      return new Response(JSON.stringify({ status: true }), { status: 200 });
    }
  );

  assert.deepEqual(response, { httpStatus: 200, result: { status: true } });
});
