function normalizeNigerianPhone(value) {
  let phone = String(value ?? "").replace(/[\s()-]/g, "");
  if (phone.startsWith("+")) phone = phone.slice(1);
  if (phone.startsWith("0")) phone = `234${phone.slice(1)}`;

  return /^234[789]\d{9}$/.test(phone) ? phone : null;
}

module.exports = { normalizeNigerianPhone };
