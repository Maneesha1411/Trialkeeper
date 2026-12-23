const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const eventRoutes = require("../src/routes/eventRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const testJwtSecret = "candidate-availability-tests-only-secret";
let server;
let baseUrl;
let enrolled;
let queries;
let nextQueryError;
let availabilityRows;
let deleteRowCount;
let slotRows;

const tokenFor = (userId, role) =>
  jwt.sign({ userId, role }, testJwtSecret, { expiresIn: "5m" });

const request = (method, route, { token, body } = {}) => {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  return fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

const futureWindow = () => {
  const start = new Date(Date.now() + 48 * 60 * 60 * 1000);
  start.setUTCMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    startTime: start.toISOString(),
    endTime: end.toISOString(),
  };
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/events", eventRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  enrolled = true;
  queries = [];
  nextQueryError = null;
  deleteRowCount = 1;
  availabilityRows = [
    {
      id: "101",
      start_time: "2027-02-01T09:00:00.000Z",
      end_time: "2027-02-01T11:00:00.000Z",
      created_at: "2026-12-20T09:00:00.000Z",
    },
  ];
  slotRows = [
    {
      id: "55",
      start_time: "2027-02-01T10:00:00.000Z",
      end_time: "2027-02-01T11:00:00.000Z",
    },
  ];

  pool.query = async (sql, values = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, values });
    if (nextQueryError) {
      const err = nextQueryError;
      nextQueryError = null;
      throw err;
    }
    if (normalized.includes("FROM events e JOIN event_candidates ec")) {
      if (!enrolled) {
        return { rows: [] };
      }
      return {
        rows: [
          {
            id: values[0],
            time_zone: "UTC",
            range_start: "2027-02-01T00:00:00.000Z",
            range_end: "2027-02-04T00:00:00.000Z",
          },
        ],
      };
    }
    if (
      normalized.startsWith("SELECT ") &&
      normalized.includes("FROM event_candidate_availability")
    ) {
      return { rows: availabilityRows };
    }
    if (normalized.startsWith("INSERT INTO event_candidate_availability")) {
      return {
        rows: [
          {
            id: "102",
            start_time: values[2],
            end_time: values[3],
            created_at: "2026-12-23T12:00:00.000Z",
          },
        ],
      };
    }
    if (normalized.startsWith("DELETE FROM event_candidate_availability")) {
      return { rows: deleteRowCount > 0 ? [{ id: values[0] }] : [] };
    }
    if (normalized.includes("FROM interviewer_availability a")) {
      return { rows: slotRows };
    }
    throw new Error(`Unexpected query: ${normalized}`);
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

test("candidate availability and slots routes require authentication and candidate role", async () => {
  const endpoints = [
    ["GET", "/api/events/12/my-availability"],
    ["POST", "/api/events/12/my-availability"],
    ["DELETE", "/api/events/12/my-availability/1"],
    ["GET", "/api/events/12/slots"],
  ];

  for (const [method, route] of endpoints) {
    const unauth = await request(method, route);
    assert.equal(unauth.status, 401);

    const interviewer = await request(method, route, {
      token: tokenFor(31, "interviewer"),
      body: method === "POST" ? futureWindow() : undefined,
    });
    assert.equal(interviewer.status, 403);

    const coordinator = await request(method, route, {
      token: tokenFor(4, "coordinator"),
      body: method === "POST" ? futureWindow() : undefined,
    });
    assert.equal(coordinator.status, 403);
  }
});

test("enrolled candidate lists their own event availability", async () => {
  const response = await request("GET", "/api/events/12/my-availability", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(result.availability, availabilityRows);
  assert.deepEqual(queries[0].values, ["12", 21]);
  assert.deepEqual(queries[1].values, ["12", 21]);
});

test("unenrolled candidate or inactive event returns 404 EVENT_NOT_FOUND", async () => {
  enrolled = false;
  for (const [method, route] of [
    ["GET", "/api/events/12/my-availability"],
    ["POST", "/api/events/12/my-availability"],
    ["DELETE", "/api/events/12/my-availability/101"],
    ["GET", "/api/events/12/slots"],
  ]) {
    const response = await request(method, route, {
      token: tokenFor(21, "candidate"),
      body: method === "POST" ? futureWindow() : undefined,
    });
    const result = await response.json();
    assert.equal(response.status, 404);
    assert.equal(result.error.code, "EVENT_NOT_FOUND");
  }
});

test("candidate creates event availability and handles validation and overlap conflicts", async () => {
  const window = futureWindow();
  const created = await request("POST", "/api/events/12/my-availability", {
    token: tokenFor(21, "candidate"),
    body: window,
  });
  const createdBody = await created.json();
  assert.equal(created.status, 201);
  assert.equal(createdBody.availability.id, "102");
  assert.equal(createdBody.availability.start_time, window.startTime);

  for (const badBody of [
    { startTime: "2027-02-01T09:00:00", endTime: "2027-02-01T10:00:00Z" },
    { startTime: "2027-02-01T11:00:00Z", endTime: "2027-02-01T10:00:00Z" },
    { startTime: window.startTime, endTime: window.endTime, extra: true },
  ]) {
    const bad = await request("POST", "/api/events/12/my-availability", {
      token: tokenFor(21, "candidate"),
      body: badBody,
    });
    assert.equal(bad.status, 400);
  }

  // Simulate PostgreSQL GiST exclusion overlap error
  pool.query = async (sql, values = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (normalized.includes("FROM events e JOIN event_candidates ec")) {
      return {
        rows: [
          {
            id: values[0],
            time_zone: "UTC",
            range_start: "2027-02-01T00:00:00.000Z",
            range_end: "2027-02-04T00:00:00.000Z",
          },
        ],
      };
    }
    throw Object.assign(new Error("overlap"), { code: "23P01" });
  };
  const overlap = await request("POST", "/api/events/12/my-availability", {
    token: tokenFor(21, "candidate"),
    body: window,
  });
  assert.equal(overlap.status, 409);
});

test("candidate deletes future availability and rejects invalid id or missing slot", async () => {
  const invalidId = await request("DELETE", "/api/events/12/my-availability/abc", {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(invalidId.status, 400);

  const deleted = await request("DELETE", "/api/events/12/my-availability/101", {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(deleted.status, 200);
  assert.match(queries[1].sql, /start_time > clock_timestamp\(\)/);

  deleteRowCount = 0;
  const missing = await request("DELETE", "/api/events/12/my-availability/999", {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(missing.status, 404);
});

test("GET /api/events/:id/slots returns available future slots excluding booked and others' holds", async () => {
  const response = await request("GET", "/api/events/12/slots", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(result.slots, [
    {
      availabilityId: "55",
      startTime: "2027-02-01T10:00:00.000Z",
      endTime: "2027-02-01T11:00:00.000Z",
    },
  ]);
  assert.match(queries[1].sql, /NOT EXISTS.*FROM interview_bookings/s);
  assert.match(queries[1].sql, /NOT EXISTS.*FROM availability_holds/s);
  assert.match(queries[1].sql, /candidate_id <> \$3/);
  assert.deepEqual(queries[1].values, [
    "2027-02-01T00:00:00.000Z",
    "2027-02-04T00:00:00.000Z",
    21,
  ]);
});

test("invalid event id returns 400 INVALID_EVENT_ID", async () => {
  const response = await request("GET", "/api/events/not-an-id/slots", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();
  assert.equal(response.status, 400);
  assert.equal(result.error.code, "INVALID_EVENT_ID");
});
