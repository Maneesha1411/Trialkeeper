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
  for (const dbName of ["trialkeeper_local", "trialkeeper_integration_test"]) {
    const res = evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: `postgresql://user:secret-pass@db.neon.tech:5433/${dbName}`,
      DB_HOST: "127.0.0.1",
      DB_PORT: "5433",
      DB_NAME: dbName,
    });
    assert.equal(res.enabled, false);
    assert.equal(res.fatal, true);
    assert.equal(res.reason.includes("secret-pass"), false);
    assert.equal(res.reason.includes("neon.tech"), false);
    assert.throws(() => assertSafeLocalPgIntegration({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: `postgresql://user:secret-pass@db.neon.tech:5433/${dbName}`,
      DB_HOST: "127.0.0.1",
      DB_PORT: "5433",
      DB_NAME: dbName,
    }));
  }
});

test("PG guard rejects loopback DATABASE_URL targeting wrong database name or wrong port", () => {
  for (const url of [
    "postgresql://postgres:pw@127.0.0.1:5433/trialkeeper_prod",
    "postgresql://postgres:pw@127.0.0.1:5433/trialkeeper",
    "postgresql://postgres:pw@127.0.0.1:5432/trialkeeper_local",
    "postgresql://postgres:pw@127.0.0.1/trialkeeper_integration_test",
  ]) {
    const res = evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DATABASE_URL: url,
    });
    assert.equal(res.enabled, false);
    assert.equal(res.fatal, true);
  }
});

test("PG guard rejects unparseable DATABASE_URL, missing config, non-loopback DB_HOST, and wrong DB_PORT", () => {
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
    }).fatal,
    true
  );
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DB_HOST: "10.0.0.5",
      DB_PORT: "5433",
      DB_NAME: "trialkeeper_local",
    }).fatal,
    true
  );
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DB_HOST: "127.0.0.1",
      DB_PORT: "5432",
      DB_NAME: "trialkeeper_integration_test",
    }).fatal,
    true
  );
  assert.equal(
    evaluatePgIntegrationGuard({
      TRIALKEEPER_PG_INTEGRATION: "1",
      DB_HOST: "127.0.0.1",
      DB_PORT: "5433",
      DB_NAME: "trialkeeper",
    }).fatal,
    true
  );
});

test("PG guard allows explicit loopback hosts on port 5433 targeting approved local test databases", () => {
  for (const dbName of ["trialkeeper_local", "trialkeeper_integration_test"]) {
    for (const url of [
      `postgresql://app:pw@127.0.0.1:5433/${dbName}`,
      `postgresql://app:pw@localhost:5433/${dbName}`,
      `postgresql://app:pw@[::1]:5433/${dbName}`,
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
        DB_PORT: "5433",
        DB_NAME: dbName,
      }).enabled,
      true
    );
  }
});
