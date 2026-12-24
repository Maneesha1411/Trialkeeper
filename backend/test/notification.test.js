const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const notificationRoutes = require("../src/routes/notificationRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const testJwtSecret = "notification-tests-only-secret";
let server;
let baseUrl;
let rows;

const tokenFor = (userId, role) =>
  jwt.sign({ userId, role }, testJwtSecret, { expiresIn: "5m" });

const request = (method, route, { token } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${baseUrl}${route}`, { method, headers });
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/notifications", notificationRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  rows = [
    {
      id: 2,
      user_id: 21,
      type: "booking_confirmed",
      title: "Interview confirmed",
      message: "Confirmed",
      event_id: 10,
      is_read: false,
      created_at: "2026-12-24T10:00:00.000Z",
    },
    {
      id: 1,
      user_id: 21,
      type: "event_enrolled",
      title: "Enrolled",
      message: "Enrolled in event",
      event_id: 10,
      is_read: true,
      created_at: "2026-12-23T10:00:00.000Z",
    },
  ];

  pool.query = async (sql, params = []) => {
    const n = sql.replace(/\s+/g, " ").trim();
    if (n.startsWith("SELECT id, type, title, message")) {
      return { rows: rows.filter((r) => r.user_id === params[0]) };
    }
    if (n.startsWith("UPDATE notifications SET is_read = TRUE WHERE id = $1 AND user_id = $2")) {
      const target = rows.find((r) => String(r.id) === String(params[0]) && r.user_id === params[1]);
      if (!target) return { rows: [] };
      target.is_read = true;
      return { rows: [{ id: target.id }] };
    }
    if (n.startsWith("UPDATE notifications SET is_read = TRUE WHERE user_id = $1")) {
      for (const r of rows) {
        if (r.user_id === params[0]) r.is_read = true;
      }
      return { rows: [] };
    }
    throw new Error(`Unexpected notification query: ${n}`);
  };
});

after(async () => {
  pool.query = originalQuery;
  if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = previousJwtSecret;
  if (server) {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

test("notifications require auth and users only see and mark their own", async () => {
  assert.equal((await request("GET", "/api/notifications")).status, 401);

  const cand = tokenFor(21, "candidate");
  const other = tokenFor(99, "candidate");

  const listRes = await request("GET", "/api/notifications", { token: cand });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.unreadCount, 1);
  assert.equal(listBody.notifications.length, 2);

  const otherMark = await request("PATCH", "/api/notifications/2/read", { token: other });
  assert.equal(otherMark.status, 404);

  const markOne = await request("PATCH", "/api/notifications/2/read", { token: cand });
  assert.equal(markOne.status, 200);
  assert.equal(rows[0].is_read, true);

  rows[0].is_read = false;
  const markAll = await request("PATCH", "/api/notifications/read-all", { token: cand });
  assert.equal(markAll.status, 200);
  assert.equal(rows[0].is_read, true);
});
