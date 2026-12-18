const BASE_URL = (
  process.env.TWOFAST_BASE_URL || "https://2fast.com.ng/api"
).replace(/\/+$/, "");

const TIMEOUT_MS = 15000;

class TwoFastError extends Error {
  constructor(message, status = 0, providerCode = null) {
    super(message);
    this.name = "TwoFastError";
    this.status = status;
    this.providerCode = providerCode;
  }
}

async function request(path, options = {}) {
  const apiKey = process.env.TWOFAST_API_KEY;

  if (!apiKey) {
    throw new TwoFastError("2FAST API key is not configured.");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(`${BASE_URL}${path}`, {
      method: options.method || "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });

    const text = await response.text();
    let data;

    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new TwoFastError("2FAST returned an invalid response.", response.status);
    }

    if (!response.ok || data?.status === "error") {
      throw new TwoFastError(
        data?.message || "2FAST request failed.",
        response.status
      );
    }

    return data;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new TwoFastError("2FAST request timed out.");
    }

    if (error instanceof TwoFastError) {
      throw error;
    }

    throw new TwoFastError("Unable to connect to 2FAST.");
  } finally {
    clearTimeout(timeout);
  }
}

function submitA2C(payload) {
  return request("/Airtime-To-Cash", {
    method: "POST",
    body: payload
  });
}

function checkA2CStatus(reference) {
  if (!reference || typeof reference !== "string") {
    throw new TwoFastError("A valid transaction reference is required.");
  }

  return request("/transaction-history", {
    method: "POST",
    body: { reference }
  });
}

module.exports = {
  submitA2C,
  checkA2CStatus,
  TwoFastError
};
