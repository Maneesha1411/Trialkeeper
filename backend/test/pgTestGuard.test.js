const assert = require("node:assert/strict");
const { test } = require("node:test");
const { assertSafeLocalPgIntegration, evaluatePgIntegrationGuard } = require("./helpers/pgTestGuard");

test("PG guard stays disabled without TRIALKEEPER_PG_INTEGRATION=1", () => {
  const res = evaluatePgIntegrationGuard({
    DATABASE_URL: "postgresql://user:pass@remote.example.com:5432/prod",
  });
  assert.equal(res.enabled, false);
  assert.equal(res.fatal, undefined);
});

test("PG guard rejects remote DATABASE_URL even when DB_HOST and DB_NAME are local", () => {
  const res = evaluatePgIntegrationGuard({
    TRIALKEEPER_PG_INTEGRATION: "1",
    DATABASE_URL: "postgresql://user:secret-pass@db.neon.tech:5432/trialkeeper_local",
    DB_HOST: "127.0.0.1",
    DB_NAME: "trialkeeper_local",
  });
  assert.equal(res.enabled, false);
  assert.equal(res.fatal, true);
  assert.equal(res.reason.includes("secret-pass"), false);
  assert.equal(res.reason.includes("neon.tech"), false);
  assert.throws(() => assertSafeLocalPgIntegration({
    TRIALKEEPER_PG_INTEGRATION: "1",
    DATABASE_URL: "postgresql://user:secret-pass@db.neon.tech:5432/trialkeeper_local",
    DB_HOST: "127.0.0.1",
    DB_NAME: "trialkeeper_local",
  }));
});

test("PG guard rejects loopback DATABASE_URL targeting wrong database name", () => {
  const res = evaluatePgIntegrationGuard({
    TRIALKEEPER_PG_INTEGRATION: "1",
    DATABASE_URL: "postgresql://postgres:pw@127.0.0.1:5433/trialkeeper_prod",
  });
  assert.equal(res.enabled, false);
  assert.equal(res.fatal, true);
});

test("PG guard rejects unparseable DATABASE_URL and non-loopback DB_HOST", () => {
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: "not-a-url",
    }).fatal,
    true
  );
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DB_HOST: "10.0.0.5",
      DB_NAME: "trialkeeper_local",
    }).fatal,
    true
  );
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DB_HOST: "127.0.0.1",
      DB_NAME: "trialkeeper",
    }).fatal,
    true
  );
});

test("PG guard allows explicit loopback hosts targeting trialkeeper_local", () => {
  for (const url of [
    "postgresql://app:pw@127.0.0.1:5433/trialkeeper_local",
    "postgresql://app:pw@localhost:5433/trialkeeper_local",
    "postgresql://app:pw@[::1]:5433/trialkeeper_local",
  ]) {
    const res = evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: url,
    });
    assert.equal(res.enabled, true);
  }

  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: "",
      DB_HOST: "127.0.0.1",
      DB_NAME: "trialkeeper_local",
    }).enabled,
    true
  );
});
