const { Pool } = require("pg");
require("dotenv").config();

const parsePositiveInt = (value, fallback) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const sslMode = (process.env.DB_SSL || "").trim().toLowerCase();
const sslConfig =
  sslMode === "true" || sslMode === "1" || sslMode === "require"
    ? {
        rejectUnauthorized:
          (process.env.DB_SSL_REJECT_UNAUTHORIZED || "true").trim().toLowerCase() !==
          "false",
      }
    : undefined;

const sharedPoolConfig = {
  max: parsePositiveInt(process.env.DB_POOL_MAX, 10),
  idleTimeoutMillis: parsePositiveInt(process.env.DB_IDLE_TIMEOUT_MS, 30000),
  connectionTimeoutMillis: parsePositiveInt(process.env.DB_CONNECTION_TIMEOUT_MS, 10000),
  ...(sslConfig ? { ssl: sslConfig } : {}),
};

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ...sharedPoolConfig,
    })
  : new Pool({
      host: process.env.DB_HOST || "localhost",
      port: Number(process.env.DB_PORT || 5432),
      database: process.env.DB_NAME || "trialkeeper",
      user: process.env.DB_USER || "postgres",
      password: process.env.DB_PASSWORD,
      ...sharedPoolConfig,
    });

pool.on("error", (err) => {
  console.error("Unexpected PostgreSQL error:", err.message);
});

module.exports = pool;
