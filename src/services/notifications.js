const { sendPushNotification } = require("./firebase");

const PREFERENCE_FIELDS = Object.freeze([
  "data_purchase",
  "withdrawals",
  "airtime_to_cash",
  "team_updates"
]);

async function notifyUser(pool, userId, category, title, body, data = {}) {
  if (!PREFERENCE_FIELDS.includes(category)) {
    throw new TypeError("Unknown notification category.");
  }

  const saved = await pool.query(
    `INSERT INTO notifications (user_id, category, title, body, data)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id`,
    [userId, category, title, body, JSON.stringify(data)]
  );
  const preferences = await pool.query(
    `SELECT ${PREFERENCE_FIELDS.join(", ")}
     FROM notification_preferences
     WHERE user_id = $1`,
    [userId]
  );
  if (preferences.rows.length &&
      preferences.rows[0][category] === false) {
    return { id: saved.rows[0].id, pushed: false };
  }

  const tokens = await pool.query(
    "SELECT fcm_token FROM user_fcm_tokens WHERE user_id = $1",
    [userId]
  );
  const results = await Promise.allSettled(
    tokens.rows.map(({ fcm_token }) =>
      sendPushNotification(fcm_token, title, body, {
        ...data,
        notification_id: saved.rows[0].id,
        category
      })
    )
  );
  for (const result of results) {
    if (result.status === "rejected") {
      console.error(
        "Firebase push delivery failed:",
        result.reason?.code || "FCM_DELIVERY_FAILED"
      );
    }
  }
  return {
    id: saved.rows[0].id,
    pushed: results.some((result) => result.status === "fulfilled")
  };
}

function dispatchNotification(pool, ...args) {
  notifyUser(pool, ...args).catch((error) => {
    console.error(
      "Notification persistence failed:",
      error.code || "NOTIFICATION_ERROR"
    );
  });
}

function dispatchDashboardUpdate(pool, changedUserId, data) {
  const operation = async () => {
    const viewers = await pool.query(
      `WITH RECURSIVE ancestry AS (
         SELECT id, role, recruited_by, operating_state
         FROM users
         WHERE id = $1
         UNION ALL
         SELECT parent.id, parent.role, parent.recruited_by, parent.operating_state
         FROM users parent
         JOIN ancestry child ON parent.id = child.recruited_by
       )
       SELECT DISTINCT token.fcm_token
       FROM user_fcm_tokens token
       JOIN users viewer ON viewer.id = token.user_id
       WHERE viewer.role IN ('CEO', 'ADMIN')
          OR viewer.id IN (SELECT id FROM ancestry WHERE role <> 'CUSTOMER')
          OR (
            viewer.role = 'STATE_MANAGER'
            AND viewer.operating_state = (
              SELECT operating_state FROM users WHERE id = $1
            )
          )`,
      [changedUserId]
    );
    const results = await Promise.allSettled(
      viewers.rows.map(({ fcm_token }) =>
        sendPushNotification(
          fcm_token,
          "Dashboard updated",
          "Your live dashboard has new activity.",
          data
        )
      )
    );
    for (const result of results) {
      if (result.status === "rejected") {
        console.error(
          "Firebase dashboard update failed:",
          result.reason?.code || "FCM_DASHBOARD_UPDATE_FAILED"
        );
      }
    }
  };
  operation().catch((error) => {
    console.error(
      "Dashboard update dispatch failed:",
      error.code || "DASHBOARD_UPDATE_ERROR"
    );
  });
}

function formatNairaFromKobo(value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new TypeError("Amount must be a non-negative integer in kobo.");
  }
  const kobo = BigInt(value);
  const naira = kobo / 100n;
  const remainder = String(kobo % 100n).padStart(2, "0");
  return `N${naira}${remainder === "00" ? "" : `.${remainder}`}`;
}

module.exports = {
  PREFERENCE_FIELDS,
  notifyUser,
  dispatchNotification,
  dispatchDashboardUpdate,
  formatNairaFromKobo
};
