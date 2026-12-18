const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sendPushNotification } = require("../src/services/firebase");
const { formatNairaFromKobo } = require("../src/services/notifications");

test("Firebase push fails explicitly when push configuration is absent", async (t) => {
  const names = ["FIREBASE_SERVICE_ACCOUNT_JSON", "FIREBASE_PROJECT_ID"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  delete process.env.FIREBASE_PROJECT_ID;

  await assert.rejects(
    sendPushNotification("test-fcm-token", "Title", "Body"),
    /Firebase push notification configuration is missing/
  );
});

test("withdrawal push amounts are formatted from integer kobo", () => {
  assert.equal(formatNairaFromKobo(500000), "N5000");
  assert.equal(formatNairaFromKobo(500050), "N5000.50");
});
