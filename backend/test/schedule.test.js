const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const scheduleRoutes = require("../src/routes/scheduleRoutes");
const { loadSchedulingContext } = require("../src/services/schedulingDataService");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const originalConnect = pool.connect;
const originalFetch = global.fetch;
const testJwtSecret = "schedule-tests-only-secret";
let server;
let baseUrl;
let fixture;
let capturedSolverRequest;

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
  return originalFetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

const validSolverResponse = ({
  candidateId = "21",
  interviewerId = "31",
  roundId = "screen",
  startTime = "2027-01-04T09:00:00Z",
  endTime = "2027-01-04T09:30:00Z",
} = {}) => ({
  status: "success",
  message: "All required interviews were scheduled.",
  schedule: [{ candidateId, interviewerId, roundId, startTime, endTime }],
  unscheduled: [],
  errors: [],
});

const mockSolver = (result, { ok = true, status = 200 } = {}) => {
  global.fetch = async (_url, options) => {
    capturedSolverRequest = JSON.parse(options.body);
    return {
      ok,
      status,
      json: async () => result,
    };
  };
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/schedules", scheduleRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  capturedSolverRequest = undefined;
  fixture = {
    event: {
      id: "5",
      time_zone: "UTC",
      start_date: "2027-01-04",
      end_date: "2027-01-04",
      candidate_buffer_minutes: 0,
      interviewer_buffer_minutes: 0,
      range_start: new Date("2027-01-04T00:00:00Z"),
      range_end: new Date("2027-01-05T00:00:00Z"),
    },
    hours: [{
      day_of_week: "MONDAY",
      start_time: "09:00:00",
      end_time: "12:00:00",
    }],
    rounds: [{
      round_id: "screen",
      round_order: 1,
      duration_minutes: 30,
      required_skills: [" JavaScript "],
    }],
    candidates: [
      { candidate_id: 21, start_time: new Date("2027-01-04T09:00:00Z"), end_time: new Date("2027-01-04T12:00:00Z") },
    ],
    interviewers: [{ interviewer_id: 31, interviewer_name: "Jordan Lee", skill_tags: [" JavaScript "] }],
    interviewerAvailability: [
      { interviewer_id: 31, start_time: new Date("2027-01-04T09:00:00Z"), end_time: new Date("2027-01-04T12:00:00Z") },
    ],
    conflicts: [],
    rooms: [],
    noEvent: false,
    databaseFailure: false,
    savedSchedules: [],
    savedAssignments: [],
    savedUnscheduled: [],
  };

  pool.connect = async () => {
    let txSnapshot = null;
    return {
      query: async (sql, values = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        if (normalized === "BEGIN") {
          txSnapshot = {
            schedules: fixture.savedSchedules.map((r) => ({ ...r })),
            assignments: fixture.savedAssignments.map((r) => ({ ...r })),
            unscheduled: fixture.savedUnscheduled.map((r) => ({ ...r })),
          };
          return { rows: [] };
        }
        if (normalized === "COMMIT") {
          txSnapshot = null;
          return { rows: [] };
        }
        if (normalized === "ROLLBACK") {
          if (txSnapshot) {
            fixture.savedSchedules = txSnapshot.schedules;
            fixture.savedAssignments = txSnapshot.assignments;
            fixture.savedUnscheduled = txSnapshot.unscheduled;
            txSnapshot = null;
          }
          return { rows: [] };
        }
        if (normalized.includes("FROM events") && normalized.includes("FOR NO KEY UPDATE")) {
          return { rows: fixture.noEvent ? [] : [{ id: fixture.event.id }] };
        }
        if (normalized.includes("COALESCE(MAX(version), 0) + 1")) {
          const versions = fixture.savedSchedules
            .filter((s) => String(s.event_id) === String(values[0]))
            .map((s) => s.version);
          const nextVersion = versions.length === 0 ? 1 : Math.max(...versions) + 1;
          return { rows: [{ next_version: nextVersion }] };
        }
        if (normalized.startsWith("INSERT INTO schedules")) {
          const nowIso = new Date().toISOString();
          const row = {
            id: String(fixture.savedSchedules.length + 1),
            event_id: String(values[0]),
            created_by: Number(values[1]),
            status: "draft",
            solver_status: values[2],
            message: values[3],
            version: Number(values[4]),
            published_at: null,
            published_by: null,
            created_at: nowIso,
            updated_at: nowIso,
          };
          fixture.savedSchedules.push(row);
          return { rows: [row] };
        }
        if (normalized.includes("FROM rooms") && normalized.includes("FOR SHARE")) {
          const requestedIds = new Set((values[0] || []).map((id) => String(id)));
          const rows = (fixture.rooms || [])
            .filter((room) => requestedIds.has(String(room.id)))
            .map((room) => ({ id: room.id }));
          return { rows };
        }
        if (normalized.includes("FROM interviewer_availability") && normalized.includes("FOR SHARE")) {
          const reqStart = Date.parse(values[1]);
          const reqEnd = Date.parse(values[2]);
          const matches = fixture.interviewerAvailability
            .map((row, idx) => ({
              id: row.id ?? String(100 + idx + 1),
              interviewer_id: row.interviewer_id,
              start_time: row.start_time,
              end_time: row.end_time,
            }))
            .filter(
              (row) =>
                String(row.interviewer_id) === String(values[0]) &&
                Date.parse(row.start_time) <= reqStart &&
                Date.parse(row.end_time) >= reqEnd
            );
          return { rows: matches.map((m) => ({ id: m.id })) };
        }
        if (normalized.startsWith("INSERT INTO schedule_assignments")) {
          const row = {
            id: String(fixture.savedAssignments.length + 1),
            schedule_id: String(values[0]),
            event_id: String(values[1]),
            round_id: values[2],
            candidate_id: String(values[3]),
            interviewer_id: String(values[4]),
            availability_id: values[5] === null ? null : String(values[5]),
            room_id: values[6] === null || values[6] === undefined ? null : String(values[6]),
            start_time: values[7],
            end_time: values[8],
            created_at: new Date().toISOString(),
          };
          fixture.savedAssignments.push(row);
          return { rows: [row] };
        }
        if (normalized.startsWith("INSERT INTO schedule_unscheduled")) {
          const row = {
            id: String(fixture.savedUnscheduled.length + 1),
            schedule_id: String(values[0]),
            event_id: String(values[1]),
            candidate_id: String(values[2]),
            round_id: values[3],
            reason_code: values[4],
            message: values[5],
            created_at: new Date().toISOString(),
          };
          fixture.savedUnscheduled.push(row);
          return { rows: [row] };
        }
        throw new Error(`Unexpected transaction query: ${normalized}`);
      },
      release: () => {},
    };
  };

  pool.query = async (sql) => {
    if (fixture.databaseFailure) {
      throw Object.assign(new Error("private database detail"), { code: "08006" });
    }
    if (sql.includes("FROM events")) {
      return { rows: fixture.noEvent ? [] : [fixture.event] };
    }
    if (sql.includes("FROM rooms")) {
      return { rows: fixture.rooms || [] };
    }
    if (sql.includes("FROM event_working_hours")) {
      return { rows: fixture.hours };
    }
    if (sql.includes("FROM event_rounds")) {
      return { rows: fixture.rounds };
    }
    if (sql.includes("FROM event_candidates")) {
      return { rows: fixture.candidates };
    }
    if (sql.includes("SELECT DISTINCT u.id AS interviewer_id")) {
      return { rows: fixture.interviewers };
    }
    if (sql.includes("FROM interview_bookings")) {
      return { rows: fixture.conflicts };
    }
    if (sql.includes("SELECT u.id AS interviewer_id")) {
      return { rows: fixture.interviewerAvailability };
    }
    throw new Error(`Unexpected schedule query: ${sql}`);
  };
  global.fetch = async () => {
    throw new Error("Unexpected solver call.");
  };
});

after(async () => {
  pool.query = originalQuery;
  pool.connect = originalConnect;
  global.fetch = originalFetch;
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

test("authentication and coordinator authorization are enforced", async () => {
  const unauthenticated = await request("POST", "/api/schedules/generate", {
    body: { eventId: "5" },
  });
  assert.equal(unauthenticated.status, 401);

  const forbidden = await request("POST", "/api/schedules/generate", {
    token: tokenFor(21, "candidate"),
    body: { eventId: "5" },
  });
  assert.equal(forbidden.status, 403);

  const interviewerForbidden = await request("POST", "/api/schedules/generate", {
    token: tokenFor(31, "interviewer"),
    body: { eventId: "5" },
  });
  assert.equal(interviewerForbidden.status, 403);
});

test("coordinator receives 404 for missing or inaccessible events", async () => {
  fixture.noEvent = true;
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 404);
  assert.equal(result.errors[0].code, "EVENT_NOT_FOUND");
});

test("solver input is assembled from database data, not request-supplied scheduling fields", async () => {
  mockSolver(validSolverResponse());
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: {
      eventId: "5",
      candidates: [{ candidateId: "attacker-controlled" }],
      rounds: [],
    },
  });
  const result = await response.json();

  assert.equal(response.status, 400);
  assert.equal(result.errors[0].code, "INVALID_REQUEST");

  const validRequest = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  assert.equal(validRequest.status, 200);
  assert.equal(capturedSolverRequest.eventId, "5");
  assert.equal(capturedSolverRequest.timeZone, "UTC");
  assert.equal(capturedSolverRequest.candidates[0].candidateId, "21");
  assert.deepEqual(capturedSolverRequest.candidates[0].breaks, []);
  assert.deepEqual(capturedSolverRequest.interviewers[0].skills, ["javascript"]);
  assert.deepEqual(capturedSolverRequest.rounds[0].requiredSkills, ["javascript"]);
});

test("database failures return a safe error", async () => {
  fixture.databaseFailure = true;
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 500);
  assert.equal(result.errors[0].code, "DATABASE_ERROR");
  assert.equal(JSON.stringify(result).includes("private database detail"), false);
});

test("missing required event scheduling data is reported explicitly", async () => {
  fixture.rounds = [];
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.errors[0].code, "MISSING_SCHEDULING_DATA");
});

test("solver timeouts return a gateway timeout", async () => {
  global.fetch = async () => {
    const error = new Error("timeout");
    error.name = "AbortError";
    throw error;
  };
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 504);
  assert.equal(result.errors[0].code, "SOLVER_TIMEOUT");
});

test("solver validation errors become safe gateway responses", async () => {
  mockSolver(
    {
      status: "error",
      message: "Request validation failed.",
      schedule: [],
      unscheduled: [],
      errors: [{
        code: "INVALID_REQUEST",
        message: "private solver detail",
        path: "candidates",
      }],
    },
    { ok: false, status: 422 }
  );
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 502);
  assert.equal(result.status, "error");
  assert.equal(JSON.stringify(result).includes("private solver detail"), false);
  assert.equal(result.errors[0].code, "SOLVER_REJECTED_REQUEST");
});

test("invalid solver assignments are rejected and never persisted", async () => {
  mockSolver(validSolverResponse({ candidateId: "999" }));
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 502);
  assert.equal(result.errors[0].code, "INVALID_SOLVER_ASSIGNMENT");
  assert.equal(Object.keys(capturedSolverRequest).includes("passwordHash"), false);
});

test("confirmed bookings are removed from candidate and interviewer availability", async () => {
  fixture.conflicts = [{
    candidate_id: 21,
    interviewer_id: 31,
    start_time: new Date("2027-01-04T10:00:00Z"),
    end_time: new Date("2027-01-04T10:30:00Z"),
  }];
  mockSolver(validSolverResponse({
    startTime: "2027-01-04T11:00:00Z",
    endTime: "2027-01-04T11:30:00Z",
  }));

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(
    capturedSolverRequest.candidates[0].availabilityIntervals,
    [
      { startTime: "2027-01-04T09:00:00.000Z", endTime: "2027-01-04T10:00:00.000Z" },
      { startTime: "2027-01-04T10:30:00.000Z", endTime: "2027-01-04T12:00:00.000Z" },
    ]
  );
  assert.deepEqual(
    capturedSolverRequest.interviewers[0].availabilityIntervals,
    capturedSolverRequest.candidates[0].availabilityIntervals
  );
});

test("scheduling query subtracts exact confirmed booking intervals rather than whole availability windows", async () => {
  const seenSql = [];
  const prevQuery = pool.query;
  pool.query = async (sql, values) => {
    seenSql.push(sql.replace(/\s+/g, " ").trim());
    return prevQuery(sql, values);
  };
  try {
    mockSolver(validSolverResponse());
    const response = await request("POST", "/api/schedules/generate", {
      token: tokenFor(1, "coordinator"),
      body: { eventId: "5" },
    });
    assert.equal(response.status, 200);
    const conflictSql = seenSql.find((s) => s.includes("FROM interview_bookings b"));
    assert.ok(conflictSql);
    assert.match(conflictSql, /b\.interviewer_id, b\.room_id, b\.start_time, b\.end_time/);
    assert.match(conflictSql, /b\.status = 'confirmed'/);
    assert.match(conflictSql, /h\.interviewer_id, h\.room_id, h\.start_time, h\.end_time/);
  } finally {
    pool.query = prevQuery;
  }
});

test("sends rooms and busy times to solver and attaches roomName to response", async () => {
  fixture.rooms = [{ id: 9, name: "Room Alpha" }];
  fixture.conflicts = [
    {
      candidate_id: 99,
      interviewer_id: 99,
      room_id: 9,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T09:30:00Z"),
    },
  ];
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [
      {
        candidateId: "21",
        roundId: "screen",
        interviewerId: "31",
        roomId: "9",
        startTime: "2027-01-04T10:00:00.000Z",
        endTime: "2027-01-04T10:30:00.000Z",
      },
    ],
    unscheduled: [],
    errors: [],
  });

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(4, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(capturedSolverRequest.rooms, [
    {
      roomId: "9",
      busyIntervals: [
        {
          startTime: "2027-01-04T09:00:00.000Z",
          endTime: "2027-01-04T09:30:00.000Z",
        },
      ],
    },
  ]);
  assert.equal(result.schedule[0].roomId, "9");
  assert.equal(result.schedule[0].roomName, "Room Alpha");
});

test("zero-availability candidate is excluded from solver and merged back as NO_AVAILABILITY", async () => {
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    {
      candidate_id: 22,
      start_time: null,
      end_time: null,
    },
  ];
  mockSolver(validSolverResponse({ candidateId: "21" }));

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(
    capturedSolverRequest.candidates.map((c) => c.candidateId),
    ["21"]
  );
  assert.equal(result.status, "partial");
  assert.equal(result.message, "A partial schedule was generated.");
  assert.equal(result.schedule.length, 1);
  assert.equal(result.schedule[0].candidateId, "21");
  assert.equal(result.unscheduled.length, 1);
  assert.equal(result.unscheduled[0].candidateId, "22");
  assert.equal(result.unscheduled[0].roundId, "screen");
  assert.equal(result.unscheduled[0].reasonCode, "NO_AVAILABILITY");
  assert.deepEqual(result.errors, []);
});

test("excluded candidate merges cleanly across multiple rounds while preserving solver reason codes", async () => {
  fixture.rounds = [
    { round_id: "screen", round_order: 1, duration_minutes: 30, required_skills: ["JavaScript"] },
    { round_id: "panel", round_order: 2, duration_minutes: 30, required_skills: ["System Design"] },
  ];
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    {
      candidate_id: 22,
      start_time: null,
      end_time: null,
    },
  ];
  mockSolver({
    status: "partial",
    message: "A partial schedule was generated.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [{
      candidateId: "21",
      roundId: "panel",
      reasonCode: "NO_COMPATIBLE_ASSIGNMENT",
      message: "No qualified interviewer and valid time satisfy availability, working hours, and breaks.",
    }],
    errors: [],
  });

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "partial");
  assert.equal(result.schedule.length, 1);
  assert.equal(result.unscheduled.length, 3);

  const pairs = [
    ...result.schedule.map((item) => `${item.candidateId}:${item.roundId}`),
    ...result.unscheduled.map((item) => `${item.candidateId}:${item.roundId}`),
  ];
  assert.equal(new Set(pairs).size, 4);
  assert.deepEqual(
    pairs.sort(),
    ["21:panel", "21:screen", "22:panel", "22:screen"]
  );

  const byKey = new Map(
    result.unscheduled.map((item) => [`${item.candidateId}:${item.roundId}`, item.reasonCode])
  );
  assert.equal(byKey.get("21:panel"), "NO_COMPATIBLE_ASSIGNMENT");
  assert.equal(byKey.get("22:screen"), "NO_AVAILABILITY");
  assert.equal(byKey.get("22:panel"), "NO_AVAILABILITY");
});

test("all candidates with zero availability skip the solver and return unschedulable", async () => {
  fixture.rounds = [
    { round_id: "screen", round_order: 1, duration_minutes: 30, required_skills: ["JavaScript"] },
    { round_id: "panel", round_order: 2, duration_minutes: 30, required_skills: ["JavaScript"] },
  ];
  fixture.candidates = [
    { candidate_id: 21, start_time: null, end_time: null },
    { candidate_id: 22, start_time: null, end_time: null },
  ];

  // global.fetch throws if called (set in beforeEach)
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "unschedulable");
  assert.equal(result.message, "No required interviews could be scheduled.");
  assert.deepEqual(result.schedule, []);
  assert.deepEqual(result.errors, []);
  assert.equal(result.unscheduled.length, 4);
  assert.ok(result.unscheduled.every((item) => item.reasonCode === "NO_AVAILABILITY"));
  assert.deepEqual(
    result.unscheduled.map((item) => `${item.candidateId}:${item.roundId}`).sort(),
    ["21:panel", "21:screen", "22:panel", "22:screen"]
  );
});

test("solver returning an excluded candidate is rejected with 502 before merging", async () => {
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    { candidate_id: 22, start_time: null, end_time: null },
  ];
  mockSolver(validSolverResponse({ candidateId: "22" }));

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 502);
  assert.equal(result.errors[0].code, "INVALID_SOLVER_ASSIGNMENT");
});

test("solver error response is not merged with excluded candidates", async () => {
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    { candidate_id: 22, start_time: null, end_time: null },
  ];
  mockSolver(
    {
      status: "error",
      message: "Solver failed.",
      schedule: [],
      unscheduled: [],
      errors: [{ code: "SOLVER_FAILURE", message: "failed" }],
    },
    { ok: true, status: 200 }
  );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "error");
  assert.deepEqual(result.unscheduled, []);
  assert.equal(result.errors[0].code, "SOLVER_FAILURE");
});

test("zero usable interviewers after bookings returns 200 unschedulable when configuration exists", async () => {
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    { candidate_id: 22, start_time: null, end_time: null },
  ];
  fixture.conflicts = [{
    candidate_id: 99,
    interviewer_id: 31,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
  }];

  // global.fetch throws if called (set in beforeEach)
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "unschedulable");
  assert.deepEqual(result.schedule, []);
  assert.deepEqual(result.errors, []);
  const byCandidate = new Map(
    result.unscheduled.map((item) => [`${item.candidateId}:${item.roundId}`, item.reasonCode])
  );
  assert.equal(byCandidate.get("21:screen"), "NO_COMPATIBLE_ASSIGNMENT");
  assert.equal(byCandidate.get("22:screen"), "NO_AVAILABILITY");
});

test("missing interviewer configuration still returns 409 MISSING_SCHEDULING_DATA", async () => {
  fixture.interviewers = [];
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();
  assert.equal(response.status, 409);
  assert.equal(result.errors[0].code, "MISSING_SCHEDULING_DATA");
  assert.equal(result.errors[0].path, "interviewers");
});

test("past candidate availability is excluded while future availability remains schedulable", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T10:00:00.000Z") });
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T10:00:00Z"),
    },
    {
      candidate_id: 22,
      start_time: new Date("2027-01-04T10:30:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];
  mockSolver(validSolverResponse({
    candidateId: "22",
    startTime: "2027-01-04T10:30:00Z",
    endTime: "2027-01-04T11:00:00Z",
  }));

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "partial");
  assert.deepEqual(
    capturedSolverRequest.candidates.map((c) => c.candidateId),
    ["22"]
  );
  assert.deepEqual(capturedSolverRequest.candidates[0].availabilityIntervals, [
    { startTime: "2027-01-04T10:30:00.000Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
  assert.equal(result.unscheduled[0].candidateId, "21");
  assert.equal(result.unscheduled[0].reasonCode, "NO_AVAILABILITY");
});

test("availability crossing now enforces strict future start on exact five-minute boundary", async () => {
  const context = await loadSchedulingContext(pool, "5", "1", {
    now: new Date("2027-01-04T09:00:00.000Z"),
  });

  assert.deepEqual(context.eligibleCandidates[0].availabilityIntervals, [
    { startTime: "2027-01-04T09:00:00.001Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
  assert.deepEqual(context.eligibleInterviewers[0].availabilityIntervals, [
    { startTime: "2027-01-04T09:00:00.001Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
});

test("booking buffer crossing now is preserved before clipping to future", async () => {
  fixture.event.candidate_buffer_minutes = 15;
  fixture.event.interviewer_buffer_minutes = 10;
  fixture.conflicts = [{
    candidate_id: 21,
    interviewer_id: 31,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T09:30:00Z"),
  }];

  const context = await loadSchedulingContext(pool, "5", "1", {
    now: new Date("2027-01-04T09:40:00.000Z"),
  });

  // Candidate blocked through 09:45:00Z (15m buffer); interviewer blocked through 09:40:00Z (clipped to 09:40:00.001Z).
  assert.deepEqual(context.eligibleCandidates[0].availabilityIntervals, [
    { startTime: "2027-01-04T09:45:00.000Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
  assert.deepEqual(context.eligibleInterviewers[0].availabilityIntervals, [
    { startTime: "2027-01-04T09:40:00.001Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
});

test("timezone-aware timestamps are clipped consistently using UTC instants", async () => {
  const context = await loadSchedulingContext(pool, "5", "1", {
    now: "2027-01-04T15:00:00+05:30", // 09:30:00Z
  });

  assert.equal(context.now, "2027-01-04T09:30:00.000Z");
  assert.deepEqual(context.eligibleCandidates[0].availabilityIntervals, [
    { startTime: "2027-01-04T09:30:00.001Z", endTime: "2027-01-04T12:00:00.000Z" },
  ]);
});

test("all-past interviewer availability returns 200 unschedulable when configuration exists", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T10:30:00.000Z") });
  fixture.interviewerAvailability = [
    {
      interviewer_id: 31,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T10:00:00Z"),
    },
  ];
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T10:30:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];

  // global.fetch throws if called (set in beforeEach)
  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.equal(result.status, "unschedulable");
  assert.equal(result.unscheduled.length, 1);
  assert.equal(result.unscheduled[0].candidateId, "21");
  assert.equal(result.unscheduled[0].reasonCode, "NO_COMPATIBLE_ASSIGNMENT");
});

test("generateSchedule includes interviewerName alongside interviewerId for multiple interviewers", async () => {
  fixture.rounds = [
    {
      round_id: "screen",
      round_order: 1,
      duration_minutes: 30,
      required_skills: ["JavaScript"],
    },
    {
      round_id: "system",
      round_order: 2,
      duration_minutes: 30,
      required_skills: ["Architecture"],
    },
  ];
  fixture.interviewers = [
    { interviewer_id: 31, interviewer_name: "Jordan Lee", skill_tags: ["JavaScript"] },
    { interviewer_id: 32, interviewer_name: "Taylor Morgan", skill_tags: ["Architecture"] },
  ];
  fixture.interviewerAvailability = [
    {
      interviewer_id: 31,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    {
      interviewer_id: 32,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];

  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "success",
        message: "All required interviews were scheduled.",
        schedule: [
          {
            candidateId: "21",
            roundId: "screen",
            interviewerId: "31",
            startTime: "2027-01-04T09:00:00.000Z",
            endTime: "2027-01-04T09:30:00.000Z",
          },
          {
            candidateId: "21",
            roundId: "system",
            interviewerId: "32",
            startTime: "2027-01-04T09:30:00.000Z",
            endTime: "2027-01-04T10:00:00.000Z",
          },
        ],
        unscheduled: [],
        errors: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.schedule.length, 2);
  assert.deepEqual(
    body.schedule.map((item) => ({
      interviewerId: item.interviewerId,
      interviewerName: item.interviewerName,
    })),
    [
      { interviewerId: "31", interviewerName: "Jordan Lee" },
      { interviewerId: "32", interviewerName: "Taylor Morgan" },
    ]
  );
});

test("Node candidate diagnostics distinguish missing, past, and booking/hold buffer conflicts", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T09:30:00.000Z") });
  fixture.event.candidate_buffer_minutes = 15;
  fixture.candidates = [
    // 21: no availability configured
    { candidate_id: 21, start_time: null, end_time: null },
    // 22: availability entirely in the past
    {
      candidate_id: 22,
      start_time: new Date("2027-01-04T08:00:00Z"),
      end_time: new Date("2027-01-04T09:15:00Z"),
    },
    // 23: future availability consumed by confirmed booking + 15m buffer
    {
      candidate_id: 23,
      start_time: new Date("2027-01-04T10:00:00Z"),
      end_time: new Date("2027-01-04T11:00:00Z"),
    },
  ];
  fixture.conflicts = [
    {
      candidate_id: 23,
      interviewer_id: 99,
      room_id: null,
      start_time: new Date("2027-01-04T10:15:00Z"),
      end_time: new Date("2027-01-04T10:45:00Z"),
    },
  ];

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, "unschedulable");
  assert.equal(body.diagnostics.summary.totalRequested, 3);
  assert.equal(body.diagnostics.summary.scheduledCount, 0);
  assert.equal(body.diagnostics.summary.unscheduledCount, 3);

  const byCand = Object.fromEntries(
    body.diagnostics.interviews.map((d) => [d.candidateId, d])
  );
  assert.equal(byCand["21"].primaryReasonCode, "CANDIDATE_AVAILABILITY_MISSING");
  assert.equal(byCand["22"].primaryReasonCode, "CANDIDATE_AVAILABILITY_IN_PAST");
  assert.equal(byCand["23"].primaryReasonCode, "CANDIDATE_AVAILABILITY_CONFLICT");
  assert.equal(byCand["23"].evidence.conflictIntervalCount, 1);
  assert.equal(byCand["23"].evidence.candidateBufferMinutes, 15);
});

test("Node interviewer reconciliation overrides false Python SKILL_SHORTAGE when qualified interviewer availability is consumed", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T08:00:00.000Z") });
  fixture.rounds = [
    {
      round_id: "screen",
      round_order: 1,
      duration_minutes: 30,
      required_skills: ["JavaScript"],
    },
  ];
  fixture.interviewers = [
    { interviewer_id: 31, interviewer_name: "Jordan Lee", skill_tags: ["JavaScript"] },
    { interviewer_id: 32, interviewer_name: "Taylor Morgan", skill_tags: ["Python"] },
  ];
  fixture.interviewerAvailability = [
    {
      interviewer_id: 31,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T10:00:00Z"),
    },
    {
      interviewer_id: 32,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];
  // Confirmed booking consumes all of Jordan Lee's (31) availability
  fixture.conflicts = [
    {
      candidate_id: 99,
      interviewer_id: 31,
      room_id: null,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T10:00:00Z"),
    },
  ];

  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "unschedulable",
        message: "No required interviews could be scheduled.",
        schedule: [],
        unscheduled: [
          {
            candidateId: "21",
            roundId: "screen",
            reasonCode: "NO_COMPATIBLE_ASSIGNMENT",
            message: "No qualified interviewer.",
          },
        ],
        errors: [],
        diagnostics: {
          summary: {
            totalRequested: 1,
            scheduledCount: 0,
            unscheduledCount: 1,
            byReason: { SKILL_SHORTAGE: 1 },
          },
          interviews: [
            {
              candidateId: "21",
              roundId: "screen",
              severity: "blocker",
              confidence: "proven",
              primaryReasonCode: "SKILL_SHORTAGE",
              reasonCodes: ["SKILL_SHORTAGE"],
              summary: "No interviewer has all required skills (javascript).",
              evidence: { qualifiedInterviewerCount: 0 },
              checks: [{ constraint: "interviewer_skills", status: "failed" }],
              suggestedActions: [],
            },
          ],
          execution: null,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  const diag = body.diagnostics.interviews[0];
  assert.equal(diag.primaryReasonCode, "INTERVIEWER_AVAILABILITY_SHORTAGE");
  assert.equal(diag.evidence.qualifiedInterviewerCount, 1);
  assert.equal(diag.evidence.qualifiedConflictIntervalCount, 1);
  assert.equal(body.diagnostics.summary.byReason.INTERVIEWER_AVAILABILITY_SHORTAGE, 1);
});

test("diagnostics merge Node-excluded and Python-evaluated multi-round candidates without duplicates and preserve backward compatibility", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T08:00:00.000Z") });
  fixture.rounds = [
    { round_id: "r1", round_order: 1, duration_minutes: 30, required_skills: ["JavaScript"] },
    { round_id: "r2", round_order: 2, duration_minutes: 30, required_skills: ["JavaScript"] },
  ];
  fixture.candidates = [
    {
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
    { candidate_id: 22, start_time: null, end_time: null },
  ];

  // Simulate solver returning no `diagnostics` property (backward compatibility)
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "partial",
        message: "A partial schedule was generated.",
        schedule: [
          {
            candidateId: "21",
            roundId: "r1",
            interviewerId: "31",
            startTime: "2027-01-04T09:00:00.000Z",
            endTime: "2027-01-04T09:30:00.000Z",
          },
        ],
        unscheduled: [
          {
            candidateId: "21",
            roundId: "r2",
            reasonCode: "RESOURCE_CONFLICT",
            message: "No conflict-free assignment was selected for this interview.",
          },
        ],
        errors: [],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.diagnostics.summary.totalRequested, 4);
  assert.equal(body.diagnostics.summary.scheduledCount, 1);
  assert.equal(body.diagnostics.summary.unscheduledCount, 3);
  assert.equal(body.diagnostics.interviews.length, 3);
  assert.ok(
    !body.diagnostics.interviews.some(
      (d) => d.candidateId === "21" && d.roundId === "r1"
    )
  );
  const keys = body.diagnostics.interviews.map((d) => `${d.candidateId}:${d.roundId}`);
  assert.equal(new Set(keys).size, 3);
});

test("candidate diagnostics distinguish outside-event availability from missing availability and handle partial availability", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T08:00:00.000Z") });
  fixture.candidates = [
    // 21: no availability at all
    { candidate_id: 21, has_any_availability: false, start_time: null, end_time: null },
    // 22: availability outside event date range
    { candidate_id: 22, has_any_availability: true, start_time: null, end_time: null },
    // 23: partial availability remaining after booking leaves 10:00-12:00 free
    {
      candidate_id: 23,
      has_any_availability: true,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];
  fixture.conflicts = [
    {
      candidate_id: 23,
      interviewer_id: 99,
      room_id: null,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T10:00:00Z"),
    },
  ];

  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "success",
        message: "All required interviews were scheduled.",
        schedule: [
          {
            candidateId: "23",
            roundId: "screen",
            interviewerId: "31",
            startTime: "2027-01-04T10:00:00.000Z",
            endTime: "2027-01-04T10:30:00.000Z",
          },
        ],
        unscheduled: [],
        errors: [],
        diagnostics: {
          summary: { totalRequested: 1, scheduledCount: 1, unscheduledCount: 0, byReason: {} },
          interviews: [],
          execution: null,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.diagnostics.summary.scheduledCount, 1);
  assert.equal(body.diagnostics.summary.unscheduledCount, 2);

  const byCand = Object.fromEntries(
    body.diagnostics.interviews.map((d) => [d.candidateId, d])
  );
  assert.equal(byCand["21"].primaryReasonCode, "CANDIDATE_AVAILABILITY_MISSING");
  assert.equal(byCand["21"].confidence, "proven");
  assert.equal(byCand["22"].primaryReasonCode, "CANDIDATE_AVAILABILITY_OUTSIDE_EVENT");
  assert.equal(byCand["22"].confidence, "proven");
  assert.equal(byCand["22"].evidence.hasAnyAvailability, true);
  assert.equal(byCand["23"], undefined);
});

test("interviewer reconciliation handles no-availability, outside-event, and mixed causes with cautious confidence", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-04T09:30:00.000Z") });
  fixture.rounds = [
    { round_id: "r_none", round_order: 1, duration_minutes: 30, required_skills: ["Rust"] },
    { round_id: "r_out", round_order: 2, duration_minutes: 30, required_skills: ["Go"] },
    { round_id: "r_mixed", round_order: 3, duration_minutes: 30, required_skills: ["JavaScript"] },
  ];
  fixture.interviewers = [
    // 31: qualified for Rust, zero availability rows
    {
      interviewer_id: 31,
      interviewer_name: "Rust NoAvail",
      skill_tags: ["Rust"],
      has_event_availability: false,
      has_any_availability: false,
    },
    // 32: qualified for Go, only outside-event availability
    {
      interviewer_id: 32,
      interviewer_name: "Go Outside",
      skill_tags: ["Go"],
      has_event_availability: false,
      has_any_availability: true,
    },
    // 33: qualified for JavaScript, past availability only
    {
      interviewer_id: 33,
      interviewer_name: "JS Past",
      skill_tags: ["JavaScript"],
      has_event_availability: true,
      has_any_availability: true,
    },
    // 34: qualified for JavaScript, future availability consumed by booking
    {
      interviewer_id: 34,
      interviewer_name: "JS Booked",
      skill_tags: ["JavaScript"],
      has_event_availability: true,
      has_any_availability: true,
    },
    // 35: eligible fallback interviewer (Python) so solver runs
    {
      interviewer_id: 35,
      interviewer_name: "Py Eligible",
      skill_tags: ["Python"],
      has_event_availability: true,
      has_any_availability: true,
    },
  ];
  fixture.interviewerAvailability = [
    {
      interviewer_id: 33,
      start_time: new Date("2027-01-04T08:00:00Z"),
      end_time: new Date("2027-01-04T09:15:00Z"),
    },
    {
      interviewer_id: 34,
      start_time: new Date("2027-01-04T10:00:00Z"),
      end_time: new Date("2027-01-04T11:00:00Z"),
    },
    {
      interviewer_id: 35,
      start_time: new Date("2027-01-04T10:00:00Z"),
      end_time: new Date("2027-01-04T12:00:00Z"),
    },
  ];
  fixture.conflicts = [
    {
      candidate_id: 99,
      interviewer_id: 34,
      room_id: null,
      start_time: new Date("2027-01-04T10:00:00Z"),
      end_time: new Date("2027-01-04T11:00:00Z"),
    },
  ];

  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "unschedulable",
        message: "No required interviews could be scheduled.",
        schedule: [],
        unscheduled: [
          { candidateId: "21", roundId: "r_none", reasonCode: "NO_COMPATIBLE_ASSIGNMENT", message: "none" },
          { candidateId: "21", roundId: "r_out", reasonCode: "NO_COMPATIBLE_ASSIGNMENT", message: "none" },
          { candidateId: "21", roundId: "r_mixed", reasonCode: "NO_COMPATIBLE_ASSIGNMENT", message: "none" },
        ],
        errors: [],
        diagnostics: {
          summary: { totalRequested: 3, scheduledCount: 0, unscheduledCount: 3, byReason: { SKILL_SHORTAGE: 3 } },
          interviews: [
            {
              candidateId: "21",
              roundId: "r_none",
              severity: "blocker",
              confidence: "proven",
              primaryReasonCode: "SKILL_SHORTAGE",
              reasonCodes: ["SKILL_SHORTAGE"],
              summary: "missing",
              evidence: { qualifiedInterviewerCount: 0 },
              checks: [],
              suggestedActions: [],
            },
            {
              candidateId: "21",
              roundId: "r_out",
              severity: "blocker",
              confidence: "proven",
              primaryReasonCode: "SKILL_SHORTAGE",
              reasonCodes: ["SKILL_SHORTAGE"],
              summary: "missing",
              evidence: { qualifiedInterviewerCount: 0 },
              checks: [],
              suggestedActions: [],
            },
            {
              candidateId: "21",
              roundId: "r_mixed",
              severity: "blocker",
              confidence: "proven",
              primaryReasonCode: "SKILL_SHORTAGE",
              reasonCodes: ["SKILL_SHORTAGE"],
              summary: "missing",
              evidence: { qualifiedInterviewerCount: 0 },
              checks: [],
              suggestedActions: [],
            },
          ],
          execution: null,
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  const byRound = Object.fromEntries(
    body.diagnostics.interviews.map((d) => [d.roundId, d])
  );

  assert.equal(byRound.r_none.primaryReasonCode, "INTERVIEWER_AVAILABILITY_MISSING");
  assert.equal(byRound.r_none.confidence, "proven");
  assert.equal(byRound.r_none.evidence.noAvailabilityCount, 1);

  assert.equal(byRound.r_out.primaryReasonCode, "INTERVIEWER_AVAILABILITY_SHORTAGE");
  assert.equal(byRound.r_out.confidence, "proven");
  assert.equal(byRound.r_out.evidence.outsideEventCount, 1);

  assert.equal(byRound.r_mixed.primaryReasonCode, "INTERVIEWER_AVAILABILITY_SHORTAGE");
  assert.equal(byRound.r_mixed.confidence, "possible");
  assert.equal(byRound.r_mixed.evidence.pastOnlyCount, 1);
  assert.equal(byRound.r_mixed.evidence.conflictConsumedCount, 1);
});

test("solver execution failures (504 timeout, 502 unavailable, 502 failure) do not fabricate per-interview diagnostics", async () => {
  // 504 SOLVER_TIMEOUT
  global.fetch = async () => {
    const err = new Error("Aborted");
    err.name = "AbortError";
    throw err;
  };
  let res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  let body = await res.json();
  assert.equal(res.status, 504);
  assert.equal(body.errors[0].code, "SOLVER_TIMEOUT");
  assert.equal(body.diagnostics, undefined);

  // 502 SOLVER_UNAVAILABLE
  global.fetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.errors[0].code, "SOLVER_UNAVAILABLE");
  assert.equal(body.diagnostics, undefined);

  // 502 SOLVER_FAILURE
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        status: "error",
        message: "Solver failed",
        schedule: [],
        unscheduled: [],
        errors: [{ code: "SOLVER_FAILURE", message: "boom" }],
      }),
      { status: 500, headers: { "content-type": "application/json" } }
    );
  res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  body = await res.json();
  assert.equal(res.status, 502);
  assert.equal(body.errors[0].code, "SOLVER_REJECTED_REQUEST");
  assert.equal(body.diagnostics, undefined);
});
