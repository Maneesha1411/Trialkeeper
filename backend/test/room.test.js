const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const roomRoutes = require("../src/routes/roomRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const testJwtSecret = "room-tests-only-secret";
let server;
let baseUrl;
let rooms;
let roomHasBookings;
let duplicateNameError;

const tokenFor = (userId, role) =>
  jwt.sign({ userId, role }, testJwtSecret, { expiresIn: "5m" });

const request = (method, route, { token, body } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/rooms", roomRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  rooms = [{ id: 1, name: "Room A", location: "Floor 2", capacity: 4 }];
  roomHasBookings = false;
  duplicateNameError = false;

  pool.query = async (sql, params = []) => {
    const n = sql.replace(/\s+/g, " ").trim();
    if (n.startsWith("SELECT id, name, location, capacity FROM rooms")) {
      return { rows: rooms };
    }
    if (n.startsWith("INSERT INTO rooms")) {
      if (duplicateNameError) {
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
      const created = { id: 2, name: params[0], location: params[1], capacity: params[2] };
      rooms.push(created);
      return { rows: [created] };
    }
    if (n.startsWith("UPDATE rooms")) {
      if (duplicateNameError) {
        throw Object.assign(new Error("duplicate"), { code: "23505" });
      }
      const targetId = Number(params[params.length - 1]);
      const room = rooms.find((r) => r.id === targetId);
      if (!room) return { rows: [] };
      const updated = { ...room, name: params[0] ?? room.name };
      return { rows: [updated] };
    }
    if (n.startsWith("SELECT id FROM interview_bookings WHERE room_id = $1")) {
      return { rows: roomHasBookings ? [{ id: 1 }] : [] };
    }
    if (n.startsWith("DELETE FROM rooms")) {
      const idx = rooms.findIndex((r) => String(r.id) === String(params[0]));
      if (idx === -1) return { rows: [] };
      rooms.splice(idx, 1);
      return { rows: [{ id: params[0] }] };
    }
    throw new Error(`Unexpected room query: ${n}`);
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

test("room routes require coordinator role", async () => {
  for (const [method, route] of [
    ["GET", "/api/rooms"],
    ["POST", "/api/rooms"],
    ["PATCH", "/api/rooms/1"],
    ["DELETE", "/api/rooms/1"],
  ]) {
    assert.equal((await request(method, route)).status, 401);
    assert.equal((await request(method, route, { token: tokenFor(21, "candidate") })).status, 403);
    assert.equal((await request(method, route, { token: tokenFor(31, "interviewer") })).status, 403);
  }
});

test("coordinator can list, create, update, and delete rooms and duplicate/in-use return 409", async () => {
  const coord = tokenFor(4, "coordinator");

  const listed = await request("GET", "/api/rooms", { token: coord });
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).rooms.length, 1);

  const created = await request("POST", "/api/rooms", {
    token: coord,
    body: { name: "Room B", location: "Floor 3", capacity: 2 },
  });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).room.name, "Room B");

  duplicateNameError = true;
  const dup = await request("POST", "/api/rooms", {
    token: coord,
    body: { name: "room a" },
  });
  assert.equal(dup.status, 409);
  duplicateNameError = false;

  const updated = await request("PATCH", "/api/rooms/1", {
    token: coord,
    body: { name: "Room A1" },
  });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).room.name, "Room A1");

  roomHasBookings = true;
  const inUse = await request("DELETE", "/api/rooms/1", { token: coord });
  assert.equal(inUse.status, 409);
  roomHasBookings = false;

  const deleted = await request("DELETE", "/api/rooms/1", { token: coord });
  assert.equal(deleted.status, 200);
});
