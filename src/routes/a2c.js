const express = require("express");
const pool = require("../config/database");
const authenticateToken = require("../middleware/auth");
const { submitA2C, checkA2CStatus, TwoFastError } = require("../services/twofast");
const { dispatchNotification, dispatchDashboardUpdate } = require("../services/notifications");

const router = express.Router();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidPhone(value) {
  return /^0[789][01]\d{8}$/.test(String(value || ""));
}

function providerReference(result) {
  const value =
    result?.identifier ??
    result?.data?.identifier ??
    result?.reference ??
    result?.data?.reference;
  return typeof value === "string" && value.trim()
    ? value.trim()
    : null;
}

function providerPaymentStatus(result) {
  const explicitStatus =
    result?.data?.transaction?.status ??
    result?.transaction?.status ??
    result?.data?.status ??
    result?.data?.payment_status ??
    result?.payment_status ??
    result?.transaction_status;
  if (explicitStatus !== undefined && explicitStatus !== null) {
    return String(explicitStatus).trim().toLowerCase();
  }
  const rootStatus = String(result?.status || "").trim().toLowerCase();
  return rootStatus === "paid" ? rootStatus : "";
}

function normalizePaymentStatus(value) {
  if (["paid", "success", "successful", "completed"].includes(value)) {
    return "SUCCESSFUL";
  }
  if (["failed", "failure", "rejected", "cancelled"].includes(value)) {
    return "FAILED";
  }
  return "PENDING";
}

function sendProviderError(res, error) {
  if (error instanceof TwoFastError) {
    console.error("2FAST A2C request failed:", error.status || "PROVIDER_ERROR");
    return res.status(502).json({
      success: false,
      message: "2FAST is temporarily unavailable."
    });
  }
  console.error("A2C request failed:", error.code || "A2C_ERROR");
  return res.status(500).json({
    success: false,
    message: "Unable to process the airtime-to-cash request."
  });
}

router.post("/submit", authenticateToken, async (req, res) => {
  const { network, phone_number: phoneNumber } = req.body || {};
  const idempotencyKey = String(req.headers["idempotency-key"] || "").trim();

  if (!Number.isSafeInteger(network) || network <= 0 ||
      !isValidPhone(phoneNumber)) {
    return res.status(400).json({
      success: false,
      message: "A valid network ID and Nigerian phone number are required."
    });
  }
  if (idempotencyKey.length < 8 || idempotencyKey.length > 120) {
    return res.status(400).json({
      success: false,
      message: "A valid Idempotency-Key header is required."
    });
  }

  try {
    const existing = await pool.query(
      `SELECT id, network, phone_number, provider_reference, status
       FROM a2c_requests
       WHERE user_id = $1 AND idempotency_key = $2`,
      [req.user.id, idempotencyKey]
    );
    if (existing.rows.length) {
      const request = existing.rows[0];
      if (request.network !== network || request.phone_number !== phoneNumber) {
        return res.status(409).json({
          success: false,
          message: "This idempotency key was used for another request."
        });
      }
      return res.status(200).json({
        success: true,
        duplicate: true,
        request_id: request.id,
        status: request.status
      });
    }

    const inserted = await pool.query(
      `INSERT INTO a2c_requests
       (user_id, idempotency_key, network, phone_number)
       VALUES ($1, $2, $3, $4)
       RETURNING id, status`,
      [req.user.id, idempotencyKey, network, phoneNumber]
    );
    const request = inserted.rows[0];

    let result;
    try {
      result = await submitA2C({
        network,
        step: 1,
        phone_number: phoneNumber
      });
    } catch (error) {
      if (error instanceof TwoFastError && error.status >= 400) {
        await pool.query(
          "UPDATE a2c_requests SET status = 'FAILED', updated_at = NOW() WHERE id = $1",
          [request.id]
        );
      }
      return sendProviderError(res, error);
    }

    const reference = providerReference(result);
    if (!reference) {
      return res.status(502).json({
        success: false,
        request_id: request.id,
        message: "2FAST did not return a trackable request reference."
      });
    }

    await pool.query(
      `UPDATE a2c_requests
       SET provider_reference = $1, updated_at = NOW()
       WHERE id = $2`,
      [reference, request.id]
    );
    return res.status(202).json({
      success: true,
      message: "Airtime-to-cash request submitted.",
      request_id: request.id,
      status: "PENDING"
    });
  } catch (error) {
    if (error.code === "23505") {
      try {
        const duplicate = await pool.query(
          `SELECT id, network, phone_number, status
           FROM a2c_requests
           WHERE user_id = $1 AND idempotency_key = $2`,
          [req.user.id, idempotencyKey]
        );
        if (duplicate.rows.length) {
          const request = duplicate.rows[0];
          if (request.network !== network ||
              request.phone_number !== phoneNumber) {
            return res.status(409).json({
              success: false,
              message: "This idempotency key was used for another request."
            });
          }
          return res.status(200).json({
            success: true,
            duplicate: true,
            request_id: request.id,
            status: request.status
          });
        }
      } catch (lookupError) {
        console.error(
          "A2C idempotency lookup failed:",
          lookupError.code || "A2C_LOOKUP_ERROR"
        );
        return res.status(500).json({
          success: false,
          message: "Unable to retrieve the existing A2C request."
        });
      }
      return res.status(409).json({
        success: false,
        message: "This request was already submitted."
      });
    }
    console.error("A2C submission failed:", error.code || "A2C_SUBMIT_ERROR");
    return res.status(500).json({
      success: false,
      message: "Unable to submit the airtime-to-cash request."
    });
  }
});

router.get("/:id/status", authenticateToken, async (req, res) => {
  const requestId = req.params.id;
  if (!UUID_PATTERN.test(requestId)) {
    return res.status(400).json({
      success: false,
      message: "Invalid A2C request ID."
    });
  }

  try {
    const result = await pool.query(
      `SELECT id, user_id, provider_reference, status
       FROM a2c_requests
       WHERE id = $1 AND user_id = $2`,
      [requestId, req.user.id]
    );
    if (!result.rows.length) {
      return res.status(404).json({
        success: false,
        message: "A2C request not found."
      });
    }

    const request = result.rows[0];
    if (request.status !== "PENDING" || !request.provider_reference) {
      return res.json({
        success: true,
        request_id: request.id,
        status: request.status
      });
    }

    const providerResult = await checkA2CStatus(request.provider_reference);
    const status = normalizePaymentStatus(providerPaymentStatus(providerResult));
    if (status === "PENDING") {
      return res.json({
        success: true,
        request_id: request.id,
        status
      });
    }

    const updated = await pool.query(
      `UPDATE a2c_requests
       SET status = $1, updated_at = NOW()
       WHERE id = $2 AND status = 'PENDING'
       RETURNING id`,
      [status, request.id]
    );
    if (status === "SUCCESSFUL" && updated.rows.length) {
      dispatchNotification(
        pool,
        request.user_id,
        "airtime_to_cash",
        "Airtime-to-cash paid",
        "Your airtime-to-cash request has been paid.",
        { type: "A2C_PAID", request_id: request.id }
      );
      dispatchDashboardUpdate(pool, request.user_id, {
        type: "DASHBOARD_UPDATE",
        event: "A2C_PAID",
        request_id: request.id
      });
    }
    return res.json({
      success: true,
      request_id: request.id,
      status
    });
  } catch (error) {
    return sendProviderError(res, error);
  }
});

module.exports = router;
