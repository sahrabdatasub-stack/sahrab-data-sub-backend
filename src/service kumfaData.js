const BASE_URL = (process.env.KUMFA_BASE_URL || "https://kumfadata.com").replace(/\/+$/, "");
const NETWORK_IDS = { mtn: 1, glo: 2, "9mobile": 3, airtel: 4 };
const ID_NETWORKS = { 1: "mtn", 2: "glo", 3: "9mobile", 4: "airtel" };
const PLAN_KEYS = { MTN_PLAN: "mtn", GLO_PLAN: "glo", "9MOBILE_PLAN": "9mobile", AIRTEL_PLAN: "airtel" };

class MeleDataError extends Error {
  constructor(message, code = "KUMFA_ERROR", status = 502) {
    super(message); this.name = "MeleDataError"; this.code = code; this.status = status;
  }
}

function getApiKey() {
  const key = process.env.KUMFA_API_TOKEN || process.env.KUMFA_API_KEY;
  if (!key || !key.trim()) throw new MeleDataError("KUMFA_API_TOKEN is not configured.", "KUMFA_NOT_CONFIGURED", 503);
  return key.trim();
}

async function kumfaRequest(path, options = {}, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(`${BASE_URL}${path}`, {
      ...options,
      headers: { Authorization: `Token ${getApiKey()}`, "Content-Type": "application/json", ...(options.headers || {}) },
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw new MeleDataError("KUMFA service is temporarily unavailable.", "KUMFA_NETWORK_ERROR", 502);
  }
  let body;
  try { body = await response.json(); }
  catch { throw new MeleDataError("KUMFA returned a malformed response.", "INVALID_KUMFA_RESPONSE", 502); }
  if (!response.ok) {
    console.error("KUMFA_HTTP", response.status, path, body?.detail || body?.message || body?.error || "");
    throw new MeleDataError("KUMFA request failed.", "KUMFA_REQUEST_FAILED", 502);
  }
  return body;
}

function normalizeNetwork(value) {
  const aliases = { mtn: "mtn", airtel: "airtel", glo: "glo", "9mobile": "9mobile", etisalat: "9mobile" };
  return aliases[String(value ?? "").trim().toLowerCase()] || ID_NETWORKS[value] || null;
}

function validateNetwork(value) {
  const network = normalizeNetwork(value);
  if (!network) throw new MeleDataError("Unsupported network.", "INVALID_NETWORK", 400);
  return network;
}

function normalizePlan(plan, network) {
  const price = Number(String(plan.plan_amount ?? plan.amount ?? plan.price ?? "").replace(/[^0-9.]/g, ""));
  const size = String(plan.plan ?? plan.data_size ?? plan.size ?? "").trim();
  if (plan.id == null || !network || !size || !Number.isFinite(price) || price <= 0) return null;
  return {
    plan_id: String(plan.id),
    plan_name: `${network.toUpperCase()} ${size} ${plan.plan_type || ""}`.trim(),
    network,
    data_size: size,
    validity: plan.month_validate ?? plan.validity ?? null,
    supplier_price_naira: price,
    supplier_price_kobo: Math.round(price * 100)
  };
}

async function getDataPlans(network, fetchImpl) {
  const wanted = network ? validateNetwork(network) : null;
  const body = await kumfaRequest("/api/user/", { method: "GET" }, fetchImpl);
  const catalog = body?.Dataplans || body?.dataplans || {};
  const plans = [];
  for (const [key, net] of Object.entries(PLAN_KEYS)) {
    if (wanted && net !== wanted) continue;
    for (const plan of catalog[key] || []) {
      const normalized = normalizePlan(plan, net);
      if (normalized) plans.push(normalized);
    }
  }
  return plans;
}

async function getPlans(network, fetchImpl) {
  try { return await getDataPlans(network, fetchImpl); }
  catch (error) { console.error("KUMFA plan catalog unavailable:", error.code || "KUMFA_ERROR"); return []; }
}

async function getWalletBalance(fetchImpl) {
  const body = await kumfaRequest("/api/user/", { method: "GET" }, fetchImpl);
  const balance = body?.user?.wallet_balance ?? body?.wallet_balance ?? body?.balance;
  if (balance == null || !Number.isFinite(Number(balance))) throw new MeleDataError("KUMFA wallet response is missing a valid balance.", "INVALID_KUMFA_WALLET", 502);
  return { balance: Number(balance), currency: "NGN" };
}

function validatePhone(phone) {
  if (!/^0[789][01]\d{8}$/.test(String(phone))) throw new MeleDataError("Invalid Nigerian phone number.", "INVALID_PHONE", 400);
}

async function purchaseData({ phone, plan, network }, fetchImpl) {
  validatePhone(phone);
  const net = validateNetwork(network);
  if (!/^\d+$/.test(String(plan))) throw new MeleDataError("Invalid plan.", "INVALID_PURCHASE_REQUEST", 400);
  return kumfaRequest("/api/data/", {
    method: "POST",
    body: JSON.stringify({ network: NETWORK_IDS[net], mobile_number: String(phone), plan: Number(plan), Ported_number: true })
  }, fetchImpl);
}

async function buyAirtime({ phone, network, amount }, fetchImpl) {
  validatePhone(phone);
  const net = validateNetwork(network);
  return kumfaRequest("/api/topup/", {
    method: "POST",
    body: JSON.stringify({ network: NETWORK_IDS[net], amount: Number(amount), mobile_number: String(phone), Ported_number: true, airtime_type: "VTU" })
  }, fetchImpl);
}

async function getDataStatus(reference, fetchImpl) {
  return kumfaRequest(`/api/data/${encodeURIComponent(reference)}`, { method: "GET" }, fetchImpl);
}

module.exports = {
  MeleDataError, getApiKey, normalizeNetwork, validateNetwork,
  getPlans, getDataPlans, buyData: purchaseData, purchaseData,
  buyAirtime, getBalance: getWalletBalance, getWalletBalance, getDataStatus
};
