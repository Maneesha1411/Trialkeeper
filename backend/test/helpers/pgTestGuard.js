const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const REQUIRED_TEST_DB = "trialkeeper_local";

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
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));

    if (!LOOPBACK_HOSTS.has(hostname)) {
      return {
        enabled: false,
        fatal: true,
        reason:
          "Refusing PostgreSQL integration tests: DATABASE_URL does not target a loopback host (127.0.0.1, localhost, or ::1).",
      };
    }

    if (dbName !== REQUIRED_TEST_DB) {
      return {
        enabled: false,
        fatal: true,
        reason: `Refusing PostgreSQL integration tests: DATABASE_URL database must be '${REQUIRED_TEST_DB}'.`,
      };
    }

    return { enabled: true, target: `${hostname}/${dbName}` };
  }

  const dbHost = (typeof env.DB_HOST === "string" && env.DB_HOST.trim()
    ? env.DB_HOST.trim()
    : "localhost"
  ).toLowerCase();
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

  if (dbName !== REQUIRED_TEST_DB) {
    return {
      enabled: false,
      fatal: true,
      reason: `Refusing PostgreSQL integration tests: DB_NAME must be '${REQUIRED_TEST_DB}'.`,
    };
  }

  return { enabled: true, target: `${dbHost}/${dbName}` };
};

const assertSafeLocalPgIntegration = (env = process.env) => {
  const result = evaluatePgIntegrationGuard(env);
  if (result.fatal) {
    throw new Error(result.reason);
  }
  return result;
};

module.exports = {
  LOOPBACK_HOSTS,
  REQUIRED_TEST_DB,
  assertSafeLocalPgIntegration,
  evaluatePgIntegrationGuard,
};
