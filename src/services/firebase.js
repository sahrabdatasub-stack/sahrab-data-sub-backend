const admin = require("firebase-admin");

let firebaseApp;

function getMessaging() {
  if (!firebaseApp) {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const projectId = process.env.FIREBASE_PROJECT_ID;
    if (!serviceAccountJson || !projectId) {
      throw new Error("Firebase push notification configuration is missing.");
    }

    let serviceAccount;
    try {
      serviceAccount = JSON.parse(serviceAccountJson);
    } catch {
      throw new Error("Firebase service account configuration is invalid.");
    }
    if (!serviceAccount || typeof serviceAccount !== "object") {
      throw new Error("Firebase service account configuration is invalid.");
    }

    firebaseApp = admin.apps.find((app) => app.name === "sahrab-push") ||
      admin.initializeApp({
        credential: admin.credential.cert({
          ...serviceAccount,
          projectId
        }),
        projectId
      }, "sahrab-push");
  }

  return admin.messaging(firebaseApp);
}

async function sendPushNotification(fcmToken, title, body, data = {}) {
  if (typeof fcmToken !== "string" || !fcmToken.trim()) {
    throw new TypeError("A valid FCM token is required.");
  }
  if (typeof title !== "string" || !title.trim() ||
      typeof body !== "string" || !body.trim()) {
    throw new TypeError("Notification title and body are required.");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TypeError("Notification data must be an object.");
  }

  const stringData = Object.fromEntries(
    Object.entries(data).map(([key, value]) => [
      key,
      typeof value === "string" ? value : JSON.stringify(value)
    ])
  );
  return getMessaging().send({
    token: fcmToken.trim(),
    notification: { title: title.trim(), body: body.trim() },
    data: stringData
  });
}

module.exports = { sendPushNotification };
