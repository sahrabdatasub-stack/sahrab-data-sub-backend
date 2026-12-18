require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const pool = require("./config/database");

const authRoutes = require("./routes/auth");
const protectedRoutes = require("./routes/protected");
const walletRoutes = require("./routes/wallet");
const transactionRoutes = require("./routes/transactions");
const paymentRoutes = require("./routes/payments");
const dataRoutes = require("./routes/data");
const ceoRoutes = require("./routes/ceo");
const staffRoutes = require("./routes/staff");
const userRoutes = require("./routes/users");
const notificationRoutes = require("./routes/notifications");
const dashboardRoutes = require("./routes/dashboard");
const a2cRoutes = require("./routes/a2c");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet());

const corsOptions = process.env.CLIENT_URL
  ? {
      origin: process.env.CLIENT_URL
        .split(",")
        .map((value) => value.trim()),
      credentials: true
    }
  : undefined;

app.use(cors(corsOptions));

app.use(express.json({
  limit: "1mb",
  verify: (req, res, buf) => {
    req.rawBody = Buffer.from(buf);
  }
}));

app.use(express.urlencoded({ extended: true }));

// Existing API routes — preserve original paths.
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1", protectedRoutes);
app.use("/api/v1/wallet", walletRoutes);
app.use("/api/v1/transactions", transactionRoutes);
app.use("/api/v1/payments", paymentRoutes);
app.use("/api/v1/data", dataRoutes);
app.use("/api/v1/ceo", ceoRoutes);
app.use("/api/v1/staff", staffRoutes);
app.use("/api/v1/users", userRoutes);
app.use("/api/v1/notifications", notificationRoutes);
app.use("/api/v1/dashboard", dashboardRoutes);
app.use("/api/v1/a2c", a2cRoutes);

// Root endpoint.
app.get("/", (req, res) => {
  res.json({
    name: "SAHRAB DATA SUB",
    company: "SAHRAB BUSINESS",
    message: "Backend API is running",
    version: "1.0.0"
  });
});

// Basic health check.
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

// Database readiness check.
app.get("/ready", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ready", database: "connected" });
  } catch (error) {
    console.error("Readiness check failed:", error.message);
    res.status(503).json({
      status: "not_ready",
      database: "disconnected"
    });
  }
});

// Additional database health endpoint.
app.get("/api/health/database", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ success: true, database: "connected" });
  } catch (error) {
    console.error("Database health check failed:", error.message);
    res.status(503).json({
      success: false,
      database: "unavailable"
    });
  }
});

// Not found.
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API route not found"
  });
});

// Central error handler.
app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error);
  }

  console.error("Server error:", error.message);

  res.status(error.status || 500).json({
    success: false,
    message: "An unexpected server error occurred."
  });
});

function startServer() {
  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });

  Promise.resolve().then(() => pool.query("SELECT 1")).catch((error) => {
    console.error("Database unavailable at startup; API will continue:", error.message);
  });

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
