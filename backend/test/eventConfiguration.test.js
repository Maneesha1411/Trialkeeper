const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const eventRoutes = require("../src/routes/eventRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const originalConnect = pool.connect;
const testJwtSecret = "event-configuration-tests-only-secret";
let server;
let baseUrl;
let eventIsOwned;
let queries;
let databaseError;
let releaseCalls;

const tokenFor = (userId, role) =>
  jwt.sign({ userId, role }, testJwtSecret, { expiresIn: "5m" });

const request = async (method, route, { token, body } = {}) => {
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

const workingHourRow = {
  id: "7",
  day_of_week: "MONDAY",
  start_time: "09:00:00",
  end_time: "17:00:00",
};

const roundRow = {
  round_id: "technical",
  round_order: 1,
  duration_minutes: 45,
  required_skills: ["javascript", "testing"],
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
  eventIsOwned = true;
  queries = [];
  databaseError = null;
  releaseCalls = [];
  const runQuery = async (sql, values = [], tx = false) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queries.push({ sql: normalized, values, tx });
    if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
      return { rows: [] };
    }
    if (databaseError) {
      throw databaseError;
    }
    if (normalized.startsWith("SELECT id FROM events")) {
      return { rows: eventIsOwned ? [{ id: "12" }] : [] };
    }
    if (normalized.startsWith("SELECT id, day_of_week")) {
      return { rows: [workingHourRow] };
    }
    if (normalized.startsWith("INSERT INTO event_working_hours")) {
      return { rows: [workingHourRow] };
    }
    if (normalized.startsWith("DELETE FROM event_working_hours")) {
      return { rows: [{ id: values[0] }] };
    }
    if (normalized.startsWith("SELECT round_id")) {
      return { rows: [roundRow] };
    }
    if (normalized.startsWith("INSERT INTO event_rounds")) {
      return { rows: [roundRow] };
    }
    if (normalized.startsWith("UPDATE event_rounds")) {
      return { rows: [roundRow] };
    }
    if (normalized.startsWith("DELETE FROM event_rounds")) {
      return { rows: [{ round_id: values[1] }] };
    }
    throw new Error(`Unexpected configuration query: ${normalized}`);
  };
  pool.query = (sql, values) => runQuery(sql, values, false);
  pool.connect = async () => ({
    query: (sql, values) => runQuery(sql, values, true),
    release: (err) => {
      releaseCalls.push(err);
    },
  });
});

after(async () => {
  pool.query = originalQuery;
  pool.connect = originalConnect;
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

test("configuration routes require authentication and coordinator role", async () => {
  const operations = [
    ["GET", "/api/events/12/working-hours"],
    ["POST", "/api/events/12/working-hours", { dayOfWeek: "MONDAY", startTime: "09:00", endTime: "10:00" }],
    ["DELETE", "/api/events/12/working-hours/7"],
    ["POST", "/api/events/12/rounds", { roundId: "tech", order: 1, durationMinutes: 30 }],
    ["PATCH", "/api/events/12/rounds/tech", { order: 2 }],
    ["DELETE", "/api/events/12/rounds/tech"],
  ];

  for (const [method, route, body] of operations) {
    const unauthenticated = await request(method, route, { body });
    assert.equal(unauthenticated.status, 401, `${method} ${route}`);
    const candidate = await request(method, route, {
      token: tokenFor(21, "candidate"),
      body,
    });
    assert.equal(candidate.status, 403, `candidate ${method} ${route}`);
    const interviewer = await request(method, route, {
      token: tokenFor(31, "interviewer"),
      body,
    });
    assert.equal(interviewer.status, 403, `interviewer ${method} ${route}`);
  }
  assert.equal(queries.length, 0);

  const unauthRounds = await request("GET", "/api/events/12/rounds");
  assert.equal(unauthRounds.status, 401);
  const interviewerRounds = await request("GET", "/api/events/12/rounds", {
    token: tokenFor(31, "interviewer"),
  });
  assert.equal(interviewerRounds.status, 403);
});

test("enrolled candidate can read rounds of an active event and others get 404", async () => {
  const originalMock = pool.query;
  let isEnrolled = true;
  pool.query = async (sql, values = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (normalized.includes("FROM events e JOIN event_candidates ec")) {
      return { rows: isEnrolled ? [{ id: values[0] }] : [] };
    }
    return originalMock(sql, values);
  };

  try {
    const allowed = await request("GET", "/api/events/12/rounds", {
      token: tokenFor(21, "candidate"),
    });
    assert.equal(allowed.status, 200);
    const allowedBody = await allowed.json();
    assert.equal(allowedBody.rounds.length, 1);
    assert.equal(allowedBody.rounds[0].roundId, "technical");

    isEnrolled = false;
    const denied = await request("GET", "/api/events/12/rounds", {
      token: tokenFor(21, "candidate"),
    });
    assert.equal(denied.status, 404);
    const deniedBody = await denied.json();
    assert.equal(deniedBody.error.code, "EVENT_NOT_FOUND");
  } finally {
    pool.query = originalMock;
  }
});

test("working hours can be listed, created, and deleted with solver-compatible fields", async () => {
  const token = tokenFor(4, "coordinator");
  const listResponse = await request("GET", "/api/events/12/working-hours", { token });
  const listed = await listResponse.json();
  assert.equal(listResponse.status, 200);
  assert.deepEqual(listed.workingHours[0], {
    id: "7",
    dayOfWeek: "MONDAY",
    startTime: "09:00:00",
    endTime: "17:00:00",
  });

  const createResponse = await request("POST", "/api/events/12/working-hours", {
    token,
    body: { dayOfWeek: "monday", startTime: "09:00", endTime: "17:00" },
  });
  const created = await createResponse.json();
  assert.equal(createResponse.status, 201);
  assert.equal(created.workingHour.dayOfWeek, "MONDAY");
  assert.deepEqual(queries[3].values, ["12", "MONDAY", "09:00", "17:00"]);
  assert.match(queries[3].sql, /VALUES \(\$1, \$2, \$3, \$4\)/);

  const deleteResponse = await request("DELETE", "/api/events/12/working-hours/7", { token });
  const deleted = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleted.workingHourId, "7");
  assert.deepEqual(queries[5].values, ["7", "12"]);
});

test("working-hour validation rejects invalid weekdays, times, and unsupported fields", async () => {
  const invalidBodies = [
    { dayOfWeek: "FUNDAY", startTime: "09:00", endTime: "10:00" },
    { dayOfWeek: "MONDAY", startTime: "25:00", endTime: "26:00" },
    { dayOfWeek: "MONDAY", startTime: "10:00", endTime: "09:00" },
    { dayOfWeek: "MONDAY", startTime: "09:00Z", endTime: "10:00Z" },
    { dayOfWeek: "MONDAY", startTime: "09:00", endTime: "10:00", eventId: 99 },
  ];
  for (const body of invalidBodies) {
    const response = await request("POST", "/api/events/12/working-hours", {
      token: tokenFor(4, "coordinator"),
      body,
    });
    assert.equal(response.status, 400);
  }
  assert.equal(queries.length, 0);
});

test("rounds can be listed, created, updated, and deleted with solver-compatible fields", async () => {
  const token = tokenFor(4, "coordinator");
  const listResponse = await request("GET", "/api/events/12/rounds", { token });
  const listed = await listResponse.json();
  assert.equal(listResponse.status, 200);
  assert.deepEqual(listed.rounds[0], {
    roundId: "technical",
    order: 1,
    durationMinutes: 45,
    requiredSkills: ["javascript", "testing"],
  });

  const createResponse = await request("POST", "/api/events/12/rounds", {
    token,
    body: {
      roundId: "technical",
      order: 1,
      durationMinutes: 45,
      requiredSkills: [" JavaScript ", "testing", "testing"],
    },
  });
  const created = await createResponse.json();
  assert.equal(createResponse.status, 201);
  assert.equal(created.round.roundId, "technical");
  const createTx = queries.filter((q) => q.tx);
  assert.equal(createTx[0].sql, "BEGIN");
  assert.match(createTx[1].sql, /SELECT id FROM events.*FOR NO KEY UPDATE/);
  assert.deepEqual(createTx[2].values, [
    "12",
    "technical",
    1,
    45,
    ["JavaScript", "testing"],
  ]);
  assert.equal(createTx[3].sql, "COMMIT");
  assert.deepEqual(releaseCalls, [undefined]);

  const patchResponse = await request("PATCH", "/api/events/12/rounds/technical", {
    token,
    body: { order: 2, requiredSkills: ["algorithms"] },
  });
  const updated = await patchResponse.json();
  assert.equal(patchResponse.status, 200);
  assert.equal(updated.round.durationMinutes, 45);
  const patchQuery = queries.find((q) => q.sql.startsWith("UPDATE event_rounds"));
  assert.match(patchQuery.sql, /UPDATE event_rounds SET round_order = \$1, required_skills = \$2/);
  assert.deepEqual(patchQuery.values, [2, ["algorithms"], "12", "technical"]);

  const deleteResponse = await request("DELETE", "/api/events/12/rounds/technical", { token });
  const deleted = await deleteResponse.json();
  assert.equal(deleteResponse.status, 200);
  assert.equal(deleted.roundId, "technical");
  const deleteQuery = queries.find((q) => q.sql.startsWith("DELETE FROM event_rounds"));
  assert.deepEqual(deleteQuery.values, ["12", "technical"]);
});

test("round validation rejects invalid IDs, ordering, duration, and skills", async () => {
  const invalidBodies = [
    { roundId: " ", order: 1, durationMinutes: 30 },
    { roundId: "tech", order: 0, durationMinutes: 30 },
    { roundId: "tech", order: 1.5, durationMinutes: 30 },
    { roundId: "tech", order: 1, durationMinutes: 0 },
    { roundId: "tech", order: 1, durationMinutes: 30, requiredSkills: [" "] },
    { roundId: "tech", order: 1, durationMinutes: 30, requiredSkills: "javascript" },
  ];
  for (const body of invalidBodies) {
    const response = await request("POST", "/api/events/12/rounds", {
      token: tokenFor(4, "coordinator"),
      body,
    });
    assert.equal(response.status, 400);
  }

  for (const body of [{ order: 0 }, { durationMinutes: -1 }, { roundId: "changed" }, {}]) {
    const response = await request("PATCH", "/api/events/12/rounds/technical", {
      token: tokenFor(4, "coordinator"),
      body,
    });
    assert.equal(response.status, 400);
  }
  assert.equal(queries.length, 0);
});

test("another coordinator and nonexistent events cannot read or change configuration", async () => {
  eventIsOwned = false;
  const token = tokenFor(99, "coordinator");
  for (const [method, route, body] of [
    ["GET", "/api/events/12/working-hours"],
    ["POST", "/api/events/12/working-hours", { dayOfWeek: "MONDAY", startTime: "09:00", endTime: "10:00" }],
    ["GET", "/api/events/12/rounds"],
    ["POST", "/api/events/12/rounds", { roundId: "tech", order: 1, durationMinutes: 30 }],
    ["PATCH", "/api/events/12/rounds/tech", { order: 2 }],
    ["DELETE", "/api/events/12/rounds/tech"],
  ]) {
    const response = await request(method, route, { token, body });
    const result = await response.json();
    assert.equal(response.status, 404);
    assert.equal(result.error.code, "EVENT_NOT_FOUND");
  }
  assert.equal(queries.filter((q) => q.sql.startsWith("SELECT id FROM events")).length, 6);
  assert.ok(queries.filter((q) => q.sql === "ROLLBACK").length === 1);
  assert.deepEqual(releaseCalls, [undefined]);
});

test("database uniqueness violations return conflict and internal details stay private", async () => {
  databaseError = Object.assign(new Error("private constraint detail"), {
    code: "23505",
  });
  const duplicate = await request("POST", "/api/events/12/rounds", {
    token: tokenFor(4, "coordinator"),
    body: { roundId: "other", order: 1, durationMinutes: 30 },
  });
  const conflict = await duplicate.json();
  assert.equal(duplicate.status, 409);
  assert.equal(conflict.error.code, "CONFIGURATION_CONFLICT");
  assert.equal(JSON.stringify(conflict).includes("private constraint detail"), false);

  databaseError = Object.assign(new Error("private database detail"), {
    code: "08006",
  });
  const failedRead = await request("GET", "/api/events/12/rounds", {
    token: tokenFor(4, "coordinator"),
  });
  const failure = await failedRead.json();
  assert.equal(failedRead.status, 500);
  assert.equal(JSON.stringify(failure).includes("private database detail"), false);
});

test("round deletion FK violation accurately reports bookings or schedules reference it", async () => {
  const token = tokenFor(4, "coordinator");
  const prevQuery = pool.query;
  try {
    pool.query = async (sql, values) => {
      if (sql.replace(/\s+/g, " ").trim().startsWith("DELETE FROM event_rounds")) {
        throw Object.assign(new Error("fk violation"), { code: "23503" });
      }
      return prevQuery(sql, values);
    };
    const response = await request("DELETE", "/api/events/12/rounds/technical", { token });
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.error.code, "ROUND_IN_USE");
    assert.equal(
      body.error.message,
      "Interview round cannot be deleted while bookings or schedules reference it."
    );
  } finally {
    pool.query = prevQuery;
  }
});

test("round deletion 23001 restrict violation also reports bookings or schedules reference it", async () => {
  const token = tokenFor(4, "coordinator");
  const prevQuery = pool.query;
  try {
    pool.query = async (sql, values) => {
      if (sql.replace(/\s+/g, " ").trim().startsWith("DELETE FROM event_rounds")) {
        throw Object.assign(new Error("restrict violation"), { code: "23001" });
      }
      return prevQuery(sql, values);
    };
    const response = await request("DELETE", "/api/events/12/rounds/technical", { token });
    const body = await response.json();
    assert.equal(response.status, 409);
    assert.equal(body.error.code, "ROUND_IN_USE");
    assert.equal(
      body.error.message,
      "Interview round cannot be deleted while bookings or schedules reference it."
    );
  } finally {
    pool.query = prevQuery;
  }
});

test("createRound locks event FOR NO KEY UPDATE so concurrent publish cannot race with round insertion", async () => {
  const timeline = [];
  let releaseEventLock;
  const eventLockHeld = new Promise((resolve) => {
    releaseEventLock = resolve;
  });
  let notifyWaiting;
  const roundWaitingForLock = new Promise((resolve) => {
    notifyWaiting = resolve;
  });

  const prevConnect = pool.connect;
  try {
    pool.connect = async () => ({
      query: async (sql, values = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        if (normalized === "BEGIN") {
          timeline.push("round:BEGIN");
          return { rows: [] };
        }
        if (normalized.includes("FROM events") && normalized.includes("FOR NO KEY UPDATE")) {
          timeline.push("round:WAIT_EVENT_LOCK");
          notifyWaiting();
          await eventLockHeld;
          timeline.push("round:ACQUIRED_EVENT_LOCK");
          return { rows: [{ id: values[0] }] };
        }
        if (normalized.startsWith("INSERT INTO event_rounds")) {
          timeline.push("round:INSERT");
          return { rows: [roundRow] };
        }
        if (normalized === "COMMIT") {
          timeline.push("round:COMMIT");
          return { rows: [] };
        }
        throw new Error(`Unexpected query: ${normalized}`);
      },
      release: (err) => releaseCalls.push(err),
    });

    // Simulate an in-flight publish holding events(12) FOR NO KEY UPDATE.
    timeline.push("publish:HOLD_EVENT_LOCK");
    const createPromise = request("POST", "/api/events/12/rounds", {
      token: tokenFor(4, "coordinator"),
      body: { roundId: "new-round", order: 2, durationMinutes: 30 },
    });

    await roundWaitingForLock;
    assert.equal(timeline.includes("round:INSERT"), false);

    // Publish completes and releases the event lock.
    timeline.push("publish:COMMIT");
    releaseEventLock();

    const response = await createPromise;
    assert.equal(response.status, 201);
    assert.deepEqual(timeline, [
      "publish:HOLD_EVENT_LOCK",
      "round:BEGIN",
      "round:WAIT_EVENT_LOCK",
      "publish:COMMIT",
      "round:ACQUIRED_EVENT_LOCK",
      "round:INSERT",
      "round:COMMIT",
    ]);
    assert.deepEqual(releaseCalls, [undefined]);
  } finally {
    pool.connect = prevConnect;
  }
});
