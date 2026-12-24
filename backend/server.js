const cors = require("cors");
const express = require("express");
require("dotenv").config();
const pool = require("./src/config/db");
const authRoutes = require("./src/routes/authRoutes");
const profileRoutes = require("./src/routes/profileRoutes");
const availabilityRoutes = require("./src/routes/availabilityRoutes");
const bookingRoutes = require("./src/routes/bookingRoutes");
const scheduleRoutes = require("./src/routes/scheduleRoutes");
const eventRoutes = require("./src/routes/eventRoutes");
const candidateRoutes = require("./src/routes/candidateRoutes");
const roomRoutes = require("./src/routes/roomRoutes");
const notificationRoutes = require("./src/routes/notificationRoutes");

const app = express();
app.disable("x-powered-by");

const parseAllowedOrigins = () => {
  const raw = process.env.ALLOWED_ORIGINS || process.env.CORS_ORIGIN || "";
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
};

const allowedOrigins = parseAllowedOrigins();
const isProduction = process.env.NODE_ENV === "production";

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});

app.use(
  cors({
    origin(origin, callback) {
      // Allow non-browser requests (no Origin header) such as health checks.
      if (!origin) {
        return callback(null, true);
      }
      if (allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      if (!isProduction && allowedOrigins.length === 0) {
        return callback(null, true);
      }
      return callback(null, false);
    },
  })
);

app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", authRoutes);
app.use("/api/profile", profileRoutes);
app.use("/api/availability", availabilityRoutes);
app.use("/api/bookings", bookingRoutes);
app.use("/api/schedules", scheduleRoutes);
app.use("/api/events", eventRoutes);
app.use("/api/candidates", candidateRoutes);
app.use("/api/rooms", roomRoutes);
app.use("/api/notifications", notificationRoutes);

app.get("/health", async (req, res) => {
  try {
    const result = await pool.query("SELECT current_database() AS database");
    const payload = {
      status: "ok",
      message: "TrialKeeper backend is running!",
    };
    if (!isProduction) {
      payload.database = result.rows[0].database;
    }

    res.status(200).json(payload);
  } catch (error) {
    console.error("Database connection failed:", error.message);

    res.status(500).json({
      status: "error",
      message: "Database connection failed",
    });
  }
});

app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({
      message: "Invalid JSON payload.",
    });
  }
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({
      message: "Request payload is too large.",
    });
  }
  console.error("Unhandled server error:", err && err.message ? err.message : "unknown error");
  return res.status(500).json({
    message: "Internal server error.",
  });
});

const validateStartupEnv = () => {
  const missing = [];
  if (!process.env.JWT_SECRET || !process.env.JWT_SECRET.trim()) {
    missing.push("JWT_SECRET");
  }
  if (!process.env.DATABASE_URL && !process.env.DB_NAME && !process.env.DB_HOST) {
    missing.push("DATABASE_URL (or DB_HOST/DB_NAME)");
  }
  if (missing.length > 0 && isProduction) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
  }
  if (missing.length > 0) {
    console.warn(`Warning: missing environment variables: ${missing.join(", ")}`);
  }
};

const startServer = () => {
  validateStartupEnv();
  const PORT = Number(process.env.PORT || 5000);
  const server = app.listen(PORT, () => {
    console.log(`TrialKeeper API running on port ${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`Received ${signal}. Shutting down gracefully...`);
    server.close(async () => {
      try {
        await pool.end();
      } catch (error) {
        console.error("Error closing PostgreSQL pool:", error.message);
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  return server;
};

if (require.main === module) {
  startServer();
}

module.exports = { app, startServer, validateStartupEnv };
