const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const REQUIRED_TEST_DB = "trialkeeper_local";
const REQUIRED_TEST_PORT = "5433";
const ALLOWED_TEST_DBS = new Set([
  "trialkeeper_local",
  "trialkeeper_integration_test",
]);

const evaluatePgIntegrationGuard = (env = process.env) => {
  if (env.TRIALKEEPER_PG_INTEGRATION !== "1") {
    return {
      enabled: false,
      reason: "Set TRIALKEEPER_PG_INTEGRATION=1 to run PostgreSQL integration tests.",
    };
  }

  const rawDatabaseUrl = typeof env.DATABASE_URL === "string" ? env.DATABASE_URL.trim() : "";

  if (rawDatabaseUrl.length > 0) {
    let parsed;
    try {
      parsed = new URL(rawDatabaseUrl);
    } catch {
      return {
        enabled: false,
        fatal: true,
        reason: "Refusing PostgreSQL integration tests: DATABASE_URL is not a valid URL.",
      };
    }

    const hostname = parsed.hostname.toLowerCase();
    const port = parsed.port;
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));

    if (!LOOPBACK_HOSTS.has(hostname)) {
      return {
        enabled: false,
        fatal: true,
        reason:
          "Refusing PostgreSQL integration tests: DATABASE_URL does not target a loopback host (127.0.0.1, localhost, or ::1).",
      };
    }

    if (port !== REQUIRED_TEST_PORT) {
      return {
        enabled: false,
        fatal: true,
        reason: `Refusing PostgreSQL integration tests: DATABASE_URL port must be ${REQUIRED_TEST_PORT}.`,
      };
    }

    if (!ALLOWED_TEST_DBS.has(dbName)) {
      return {
        enabled: false,
        fatal: true,
        reason:
          "Refusing PostgreSQL integration tests: DATABASE_URL database must be 'trialkeeper_local' or 'trialkeeper_integration_test'.",
      };
    }

    return { enabled: true, target: `${hostname}:${port}/${dbName}` };
  }

  const dbHost = (typeof env.DB_HOST === "string" && env.DB_HOST.trim()
    ? env.DB_HOST.trim()
    : "localhost"
  ).toLowerCase();
  const dbPort = typeof env.DB_PORT === "string" ? env.DB_PORT.trim() : "";
  const dbName = typeof env.DB_NAME === "string" && env.DB_NAME.trim()
    ? env.DB_NAME.trim()
    : "trialkeeper";

  if (!LOOPBACK_HOSTS.has(dbHost)) {
    return {
      enabled: false,
      fatal: true,
      reason:
        "Refusing PostgreSQL integration tests: DB_HOST does not target a loopback host (127.0.0.1, localhost, or ::1).",
    };
  }

  if (dbPort !== REQUIRED_TEST_PORT) {
    return {
      enabled: false,
      fatal: true,
      reason: `Refusing PostgreSQL integration tests: DB_PORT must be ${REQUIRED_TEST_PORT}.`,
    };
  }

  if (!ALLOWED_TEST_DBS.has(dbName)) {
    return {
      enabled: false,
      fatal: true,
      reason:
        "Refusing PostgreSQL integration tests: DB_NAME must be 'trialkeeper_local' or 'trialkeeper_integration_test'.",
    };
  }

  return { enabled: true, target: `${dbHost}:${dbPort}/${dbName}` };
};

const assertSafeLocalPgIntegration = (env = process.env) => {
  const result = evaluatePgIntegrationGuard(env);
  if (result.fatal) {
    throw new Error(result.reason);
  }
  return result;
};

module.exports = {
  ALLOWED_TEST_DBS,
  LOOPBACK_HOSTS,
  REQUIRED_TEST_DB,
  REQUIRED_TEST_PORT,
  assertSafeLocalPgIntegration,
  evaluatePgIntegrationGuard,
};
