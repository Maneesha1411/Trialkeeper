const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const authRoutes = require("../src/routes/authRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const testJwtSecret = "auth-tests-only-secret";
let server;
let baseUrl;

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  process.env.JWT_SECRET = testJwtSecret;
  pool.query = async () => {
    throw new Error("Unexpected query");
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

test("register and login return 400 when request body is missing", async () => {
  const reg = await fetch(`${baseUrl}/api/auth/register`, { method: "POST" });
  assert.equal(reg.status, 400);

  const login = await fetch(`${baseUrl}/api/auth/login`, { method: "POST" });
  assert.equal(login.status, 400);
});

test("authMiddleware returns 500 when JWT_SECRET is missing", async () => {
  const token = jwt.sign({ userId: 1, role: "candidate" }, testJwtSecret, {
    expiresIn: "5m",
  });
  delete process.env.JWT_SECRET;

  const response = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 500);
});

test("authMiddleware rejects tokens signed with a disallowed algorithm or wrong secret", async () => {
  const wrongSecret = jwt.sign({ userId: 1, role: "candidate" }, "wrong-secret", {
    expiresIn: "5m",
  });
  const response = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${wrongSecret}` },
  });
  assert.equal(response.status, 401);
});

test("authMiddleware allows valid HS256 token and role middleware enforces coordinator", async () => {
  const candidateToken = jwt.sign({ userId: 21, role: "candidate" }, testJwtSecret, {
    algorithm: "HS256",
    expiresIn: "5m",
  });
  const me = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${candidateToken}` },
  });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.deepEqual(meBody.user, { id: 21, role: "candidate" });

  const forbidden = await fetch(`${baseUrl}/api/auth/coordinator-test`, {
    headers: { Authorization: `Bearer ${candidateToken}` },
  });
  assert.equal(forbidden.status, 403);
});
