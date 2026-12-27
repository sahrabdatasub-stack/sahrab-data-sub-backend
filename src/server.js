import express from "express";
import cors from "cors";
import pg from "pg";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import a2cRouter from "./routes/a2c.js";
import authRouter from "./routes/auth.js";
import ceoRouter from "./routes/ceo.js";
import dashboardRouter from "./routes/dashboard.js";
import dataRouter from "./routes/data.js";
import notificationsRouter from "./routes/notifications.js";
import paymentsRouter from "./routes/payments.js";
import protectedRouter from "./routes/protected.js";
import staffRouter from "./routes/staff.js";
import transactionsRouter from "./routes/transactions.js";
import usersRouter from "./routes/users.js";
import walletRouter from "./routes/wallet.js";

const app = express();
app.use(cors());
app.use(express.json());

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

app.get("/", (_req, res) => {
  res.json({ success: true, message: "Sahrab Data Sub API is live" });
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
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Could not load data plans" });
  }
});

app.post("/api/v1/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, message: "Email and password are required" });
    }

    const result = await pool.query(
      "SELECT id, full_name, email, phone, password_hash, role, status FROM public.users WHERE lower(email) = lower($1)",
      [email]
    );

    const user = result.rows[0];
    if (!user) {
      return res.status(401).json({ success: false, message: "Could not authenticate you" });
    }

    if (user.status !== "ACTIVE") {
      return res.status(403).json({ success: false, message: "Account is not active" });
    }

    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) {
      return res.status(401).json({ success: false, message: "Could not authenticate you" });
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({
      success: true,
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        status: user.status,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: "Server error" });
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

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
