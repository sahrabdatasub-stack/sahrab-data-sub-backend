const express = require("express");
const cors = require("cors");
const pool = require("./config/database");
const a2cRouter = require("./routes/a2c");
const authRouter = require("./routes/auth");
const ceoRouter = require("./routes/ceo");
const dashboardRouter = require("./routes/dashboard");
const dataRouter = require("./routes/data");
const notificationsRouter = require("./routes/notifications");
const paymentsRouter = require("./routes/payments");
const protectedRouter = require("./routes/protected");
const staffRouter = require("./routes/staff");
const transactionsRouter = require("./routes/transactions");
const usersRouter = require("./routes/users");
const walletRouter = require("./routes/wallet");

const app = express();
app.use(cors());
app.use(express.json());

app.get("/", (_req, res) => {
  res.json({ success: true, message: "Sahrab Data Sub API is live" });
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/api/v1/data-plans", async (req, res) => {
  try {
    const network = req.query.network;
    const result = network
      ? await pool.query(
          "SELECT * FROM public.data_plans WHERE is_active = true AND upper(network) = upper($1) ORDER BY price ASC",
          [network]
        )
      : await pool.query(
          "SELECT * FROM public.data_plans WHERE is_active = true ORDER BY network, price ASC"
        );
    res.json({ success: true, data: result.rows });
  } catch (error) {
    console.error("Legacy data plans unavailable:", error.code || error.message);
    res.status(500).json({
      success: false,
      message: "Could not load data plans"
    });
  }
});

app.use("/api/v1/auth", authRouter);
app.use("/api/v1/a2c", a2cRouter);
app.use("/api/v1/ceo", ceoRouter);
app.use("/api/v1/dashboard", dashboardRouter);
app.use("/api/v1/data", dataRouter);
app.use("/api/v1/notifications", notificationsRouter);
app.use("/api/v1/payments", paymentsRouter);
app.use("/api/v1/protected", protectedRouter);
app.use("/api/v1/staff", staffRouter);
app.use("/api/v1/transactions", transactionsRouter);
app.use("/api/v1/users", usersRouter);
app.use("/api/v1/wallet", walletRouter);

function startServer(port = process.env.PORT || 3000) {
  return app.listen(port, () => {
    console.log(`Server running on port ${port}`);
  });
}

if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
