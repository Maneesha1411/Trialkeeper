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
let blockedSlotRows;
let candidateBookingRows;
let workingHourRows;
let roundRow;
let eventMeta;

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

const futureWindow = () => ({
  startTime: "2027-02-01T09:00:00.000Z",
  endTime: "2027-02-01T10:00:00.000Z",
});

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
      interviewer_id: 31,
      skill_tags: ["javascript", "react"],
      start_time: "2027-02-01T09:00:00.000Z",
      end_time: "2027-02-01T12:00:00.000Z",
      db_now: "2026-12-24T07:00:00.000Z",
    },
  ];
  blockedSlotRows = [];
  candidateBookingRows = [];
  workingHourRows = [
    {
      day_of_week: "MONDAY",
      start_time: "09:00:00",
      end_time: "17:00:00",
    },
  ];
  roundRow = { duration_minutes: 30, required_skills: [] };
  eventMeta = {
    time_zone: "UTC",
    start_date: "2027-02-01",
    end_date: "2027-02-03",
    range_start: "2027-02-01T00:00:00.000Z",
    range_end: "2027-02-04T00:00:00.000Z",
  };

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
            ...eventMeta,
          },
        ],
      };
    }
    if (normalized.includes("FROM event_working_hours")) {
      return { rows: workingHourRows };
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
    if (normalized.includes("FROM event_rounds")) {
      return { rows: roundRow ? [roundRow] : [] };
    }
    if (normalized.includes("FROM interviewer_availability a")) {
      return { rows: slotRows };
    }
    if (normalized.includes("FROM interview_bookings b") && normalized.includes("FROM availability_holds h")) {
      return { rows: blockedSlotRows };
    }
    if (normalized.includes("FROM interview_bookings b") && normalized.includes("b.candidate_id = $3")) {
      return { rows: candidateBookingRows };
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
    { startTime: "2027-01-31T23:00:00Z", endTime: "2027-02-01T00:30:00Z" },
    { startTime: "2027-02-04T00:00:00Z", endTime: "2027-02-04T01:00:00Z" },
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

test("GET /api/events/:id/slots returns free sub-intervals excluding confirmed bookings and others' holds", async () => {
  blockedSlotRows = [
    {
      interviewer_id: 31,
      start_time: "2027-02-01T10:00:00.000Z",
      end_time: "2027-02-01T10:30:00.000Z",
    },
  ];

  const response = await request("GET", "/api/events/12/slots", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(result.slots, [
    {
      availabilityId: "55",
      startTime: "2027-02-01T09:00:00.000Z",
      endTime: "2027-02-01T10:00:00.000Z",
    },
    {
      availabilityId: "55",
      startTime: "2027-02-01T10:30:00.000Z",
      endTime: "2027-02-01T12:00:00.000Z",
    },
  ]);
  const blockedQuery = queries.find((q) => q.sql.includes("FROM interview_bookings b"));
  assert.ok(blockedQuery);
  assert.match(blockedQuery.sql, /b\.status = 'confirmed'/);
  assert.match(blockedQuery.sql, /h\.candidate_id <> \$3/);
  assert.deepEqual(blockedQuery.values, [
    "2027-02-01T00:00:00.000Z",
    "2027-02-04T00:00:00.000Z",
    21,
  ]);
});

test("GET /api/events/:id/slots filters sub-intervals shorter than round duration when roundId is provided", async () => {
  blockedSlotRows = [
    {
      interviewer_id: 31,
      start_time: "2027-02-01T09:15:00.000Z",
      end_time: "2027-02-01T10:00:00.000Z",
    },
  ];
  roundRow = { duration_minutes: 30 };

  const response = await request("GET", "/api/events/12/slots?roundId=screen", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  // 09:00-09:15 is only 15m and filtered out; 10:00-12:00 remains.
  assert.deepEqual(result.slots, [
    {
      availabilityId: "55",
      startTime: "2027-02-01T10:00:00.000Z",
      endTime: "2027-02-01T12:00:00.000Z",
    },
  ]);

  roundRow = null;
  const missingRound = await request("GET", "/api/events/12/slots?roundId=missing", {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(missingRound.status, 404);
});

test("M4: GET /api/events/:id/slots excludes the candidate's own confirmed bookings", async () => {
  candidateBookingRows = [
    {
      start_time: "2027-02-01T10:00:00.000Z",
      end_time: "2027-02-01T11:00:00.000Z",
    },
  ];
  const response = await request("GET", "/api/events/12/slots", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.slots, [
    {
      availabilityId: "55",
      startTime: "2027-02-01T09:00:00.000Z",
      endTime: "2027-02-01T10:00:00.000Z",
    },
    {
      availabilityId: "55",
      startTime: "2027-02-01T11:00:00.000Z",
      endTime: "2027-02-01T12:00:00.000Z",
    },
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

test("GET /api/events/:id/slots clips to working hours in event timezone and filters by required skills", async () => {
  eventMeta = {
    time_zone: "Asia/Kolkata",
    start_date: "2027-02-01",
    end_date: "2027-02-01",
    range_start: "2027-01-31T18:30:00.000Z",
    range_end: "2027-02-01T18:30:00.000Z",
  };
  // 09:00-11:00 IST = 03:30-05:30 UTC
  workingHourRows = [
    { day_of_week: "MONDAY", start_time: "09:00:00", end_time: "11:00:00" },
  ];
  roundRow = {
    duration_minutes: 30,
    required_skills: ["React", "TypeScript"],
  };
  slotRows = [
    {
      id: "55",
      interviewer_id: 31,
      skill_tags: ["react"], // missing TypeScript
      start_time: "2027-02-01T02:00:00.000Z",
      end_time: "2027-02-01T07:00:00.000Z",
      db_now: "2026-12-24T07:00:00.000Z",
    },
    {
      id: "56",
      interviewer_id: 32,
      skill_tags: ["typescript", "react", "node"],
      start_time: "2027-02-01T02:00:00.000Z",
      end_time: "2027-02-01T07:00:00.000Z",
      db_now: "2026-12-24T07:00:00.000Z",
    },
  ];

  const response = await request("GET", "/api/events/12/slots?roundId=frontend", {
    token: tokenFor(21, "candidate"),
  });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(result.slots, [
    {
      availabilityId: "56",
      startTime: "2027-02-01T03:30:00.000Z",
      endTime: "2027-02-01T05:30:00.000Z",
    },
  ]);
});
