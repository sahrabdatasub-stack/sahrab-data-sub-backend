const TERMII_BASE_URL = "https://api.ng.termii.com/api";

class OtpError extends Error {
  constructor(message, status = 400, code = "INVALID_OTP") {
    super(message);
    this.name = "OtpError";
    this.status = status;
    this.code = code;
  }
}

function getTermiiApiKey() {
  const apiKey = process.env.TERMII_API_KEY;
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new OtpError(
      "OTP delivery is unavailable.",
      503,
      "OTP_DELIVERY_UNAVAILABLE"
    );
  }
  return apiKey.trim();
}

function normalizeNigerianPhone(value) {
  let phone = String(value ?? "").replace(/[\s()-]/g, "");
  if (phone.startsWith("+")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = `234${phone.slice(1)}`;

  return /^234[789]\d{9}$/.test(phone) ? phone : null;
}

async function sendTermiiOtp(phone, purpose, fetchImpl = globalThis.fetch) {
  const apiKey = getTermiiApiKey();
  const recipient = normalizeNigerianPhone(phone);
  if (!recipient) {
    throw new OtpError(
      "A valid Nigerian phone number is required.",
      400,
      "INVALID_PHONE"
    );
  }
  if (typeof fetchImpl !== "function") {
    throw new OtpError(
      "OTP delivery is unavailable.",
      503,
      "OTP_DELIVERY_UNAVAILABLE"
    );
  }

  const purposeText = purpose === "CUSTOMER_ACTIVATION"
    ? "activate your account"
    : "reset your transaction PIN";
  let response;
  try {
    response = await fetchImpl(`${TERMII_BASE_URL}/sms/otp/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        to: recipient,
        from: process.env.TERMII_SENDER_ID || "SAHRAB",
        message_type: "NUMERIC",
        pin_type: "NUMERIC",
        pin_length: 6,
        pin_attempts: 3,
        pin_time_to_live: 5,
        pin_placeholder: "< 123456 >",
        message_text: `Your SAHRAB code to ${purposeText} is < 123456 >. It expires in 5 minutes.`,
        channel: "generic"
      }),
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new OtpError(
      "OTP delivery is unavailable.",
      503,
      "OTP_DELIVERY_UNAVAILABLE"
    );
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new OtpError(
      "OTP delivery is unavailable.",
      503,
      "OTP_DELIVERY_UNAVAILABLE"
    );
  }

  const pinId = body && (body.pinId || body.pin_id);
  if (!response.ok || typeof pinId !== "string" || !pinId) {
    throw new OtpError(
      "OTP delivery is unavailable.",
      503,
      "OTP_DELIVERY_UNAVAILABLE"
    );
  }
  return pinId;
}

async function verifyTermiiOtp(pinId, pin, fetchImpl = globalThis.fetch) {
  const apiKey = getTermiiApiKey();
  if (typeof pinId !== "string" || !pinId ||
      typeof pin !== "string" || !/^\d{6}$/.test(pin)) {
    return false;
  }
  if (typeof fetchImpl !== "function") {
    throw new OtpError(
      "OTP verification is unavailable.",
      503,
      "OTP_VERIFICATION_UNAVAILABLE"
    );
  }

  let response;
  try {
    response = await fetchImpl(`${TERMII_BASE_URL}/sms/otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: apiKey, pin_id: pinId, pin }),
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    throw new OtpError(
      "OTP verification is unavailable.",
      503,
      "OTP_VERIFICATION_UNAVAILABLE"
    );
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throw new OtpError(
      "OTP verification is unavailable.",
      503,
      "OTP_VERIFICATION_UNAVAILABLE"
    );
  }
  if (!response.ok) {
    throw new OtpError(
      "OTP verification is unavailable.",
      503,
      "OTP_VERIFICATION_UNAVAILABLE"
    );
  }
  return body && (body.verified === true ||
    String(body.verified).toLowerCase() === "true");
}

module.exports = {
  OtpError,
  getTermiiApiKey,
  normalizeNigerianPhone,
  sendTermiiOtp,
  verifyTermiiOtp
};
