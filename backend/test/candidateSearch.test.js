const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const candidateRoutes = require("../src/routes/candidateRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const testJwtSecret = "candidate-search-tests-only-secret";
let server;
let baseUrl;
let queries;
let dbError;

const tokenFor = (userId, role) =>
  jwt.sign({ userId, role }, testJwtSecret, { expiresIn: "5m" });

const request = (route, { token } = {}) =>
  fetch(`${baseUrl}${route}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use("/api/candidates", candidateRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  queries = [];
  dbError = null;
  pool.query = async (sql, values = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, values });
    if (dbError) {
      throw dbError;
    }
    return {
      rows: [
        { id: 21, name: "Alice Johnson", email: "alice@example.com" },
      ],
    };
  };
});

after(async () => {
  pool.query = originalQuery;
  if (previousJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = previousJwtSecret;
  }
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("candidate search requires coordinator role", async () => {
  assert.equal((await request("/api/candidates?search=ali")).status, 401);
  assert.equal(
    (await request("/api/candidates?search=ali", { token: tokenFor(21, "candidate") })).status,
    403
  );
  assert.equal(
    (await request("/api/candidates?search=ali", { token: tokenFor(31, "interviewer") })).status,
    403
  );
});

test("candidate search escapes LIKE wildcards and filters role = candidate", async () => {
  const response = await request(
    `/api/candidates?search=${encodeURIComponent("100%_a\\b")}&limit=5`,
    { token: tokenFor(4, "coordinator") }
  );
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(result.candidates, [
    { id: 21, name: "Alice Johnson", email: "alice@example.com" },
  ]);
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /WHERE role = 'candidate'/);
  assert.match(queries[0].sql, /ILIKE \$1 ESCAPE '\\'/);
  assert.deepEqual(queries[0].values, ["%100\\%\\_a\\\\b%", 5]);
});

test("candidate search also supports q alias and default limit", async () => {
  const response = await request("/api/candidates?q=alice@example.com", {
    token: tokenFor(4, "coordinator"),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(queries[0].values, ["%alice@example.com%", 20]);
});

test("candidate search validates query length and limit bounds", async () => {
  for (const url of [
    "/api/candidates",
    "/api/candidates?search=a",
    "/api/candidates?search=%20%20",
    `/api/candidates?search=${"a".repeat(101)}`,
    "/api/candidates?search=alice&limit=0",
    "/api/candidates?search=alice&limit=51",
    "/api/candidates?search=alice&limit=abc",
  ]) {
    const response = await request(url, { token: tokenFor(4, "coordinator") });
    assert.equal(response.status, 400);
  }
  assert.equal(queries.length, 0);
});

test("candidate search hides internal database errors", async () => {
  dbError = Object.assign(new Error("private db error"), { code: "08006" });
  const response = await request("/api/candidates?search=alice", {
    token: tokenFor(4, "coordinator"),
  });
  const result = await response.json();
  assert.equal(response.status, 500);
  assert.equal(result.error.code, "CANDIDATE_SEARCH_FAILED");
  assert.equal(JSON.stringify(result).includes("private db error"), false);
});
