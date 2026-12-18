const PAYSTACK_BASE_URL = "https://api.paystack.co";
const REQUEST_TIMEOUT_MS = 20000;

async function requestPaystack(path, options = {}, fetchImpl = globalThis.fetch) {
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) {
    throw new Error("PAYSTACK_NOT_CONFIGURED");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("PAYSTACK_FETCH_UNAVAILABLE");
  }

  let response;
  try {
    response = await fetchImpl(`${PAYSTACK_BASE_URL}${path}`, {
      method: options.method || "GET",
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {})
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch {
    throw new Error("PAYSTACK_NETWORK_ERROR");
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("INVALID_PAYSTACK_RESPONSE");
  }

  return { httpStatus: response.status, result };
}

module.exports = { requestPaystack };
