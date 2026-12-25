const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const scheduleRoutes = require("../src/routes/scheduleRoutes");
const eventRoutes = require("../src/routes/eventRoutes");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const originalConnect = pool.connect;
const originalFetch = global.fetch;
const testJwtSecret = "schedule-drafts-tests-only-secret";

let server;
let baseUrl;
let db;
let queryLog;
let connectCount;
let releaseCalls;
let eventLockChain;
let rowLockChain;
let injectFailure;

const tokenFor = (userId, role = "coordinator") =>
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

const withMutex = async (map, key, fn) => {
  const prev = map.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  map.set(key, prev.then(() => next));
  await prev;
  return () => {
    release();
    if (map.get(key) === next) {
      map.delete(key);
    }
  };
};

const mockSolver = (result, { ok = true, status = 200 } = {}) => {
  global.fetch = async () => ({
    ok,
    status,
    json: async () => (typeof result === "function" ? result() : result),
  });
};

const resetDb = () => {
  queryLog = [];
  connectCount = 0;
  releaseCalls = [];
  eventLockChain = new Map();
  rowLockChain = new Map();
  injectFailure = null;
  db = {
    events: [
      {
        id: "5",
        coordinator_id: 1,
        name: "Spring Hiring",
        time_zone: "UTC",
        start_date: "2027-01-04",
        end_date: "2027-01-04",
        candidate_buffer_minutes: 0,
        interviewer_buffer_minutes: 0,
        is_active: true,
        range_start: new Date("2027-01-04T00:00:00Z"),
        range_end: new Date("2027-01-05T00:00:00Z"),
      },
      {
        id: "6",
        coordinator_id: 2,
        name: "Other Coordinator Event",
        time_zone: "UTC",
        start_date: "2027-01-04",
        end_date: "2027-01-04",
        candidate_buffer_minutes: 0,
        interviewer_buffer_minutes: 0,
        is_active: true,
        range_start: new Date("2027-01-04T00:00:00Z"),
        range_end: new Date("2027-01-05T00:00:00Z"),
      },
    ],
    hours: [{
      event_id: "5",
      day_of_week: "MONDAY",
      start_time: "09:00:00",
      end_time: "12:00:00",
    }],
    rounds: [{
      event_id: "5",
      round_id: "screen",
      round_order: 1,
      duration_minutes: 30,
      required_skills: ["JavaScript"],
    }],
    candidates: [
      {
        event_id: "5",
        candidate_id: 21,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
      },
    ],
    interviewers: [
      { interviewer_id: 31, skill_tags: ["JavaScript"] },
    ],
    interviewerAvailability: [
      {
        id: "101",
        interviewer_id: 31,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
      },
    ],
    conflicts: [],
    schedules: [],
    assignments: [],
    unscheduled: [],
    nextScheduleId: 1,
    nextAssignmentId: 1,
    nextUnscheduledId: 1,
  };
};

const runReadQuery = async (sql, values = [], targetDb = db) => {
  const normalized = sql.replace(/\s+/g, " ").trim();
  queryLog.push({ sql: normalized, values });

  if (injectFailure && injectFailure.match(normalized)) {
    const err = injectFailure.error;
    if (injectFailure.once !== false) {
      injectFailure = null;
    }
    throw err;
  }

  // Event lookups
  if (normalized.includes("FROM events") && normalized.includes("is_active = TRUE")) {
    const rows = targetDb.events.filter(
      (e) =>
        String(e.id) === String(values[0]) &&
        Number(e.coordinator_id) === Number(values[1]) &&
        e.is_active === true
    );
    return { rows };
  }
  if (normalized.startsWith("SELECT id FROM events WHERE id = $1 AND coordinator_id = $2")) {
    const rows = targetDb.events.filter(
      (e) =>
        String(e.id) === String(values[0]) &&
        Number(e.coordinator_id) === Number(values[1])
    );
    return { rows: rows.map((e) => ({ id: e.id })) };
  }
  if (normalized.includes("FROM event_working_hours")) {
    return {
      rows: targetDb.hours.filter((h) => String(h.event_id) === String(values[0])),
    };
  }
  if (normalized.includes("FROM event_rounds")) {
    return {
      rows: targetDb.rounds.filter((r) => String(r.event_id) === String(values[0])),
    };
  }
  if (normalized.includes("FROM event_candidates")) {
    return {
      rows: targetDb.candidates.filter((c) => String(c.event_id) === String(values[0])),
    };
  }
  if (normalized.includes("SELECT DISTINCT u.id AS interviewer_id")) {
    return { rows: targetDb.interviewers };
  }
  if (normalized.includes("FROM rooms r WHERE NOT EXISTS")) {
    const scheduleId = String(values[0]);
    const assignmentId = String(values[1]);
    const reqStart = Date.parse(values[2]);
    const reqEnd = Date.parse(values[3]);
    const rows = (targetDb.rooms || [])
      .filter((room) => {
        const draftOverlap = targetDb.assignments.some(
          (a) =>
            String(a.schedule_id) === scheduleId &&
            String(a.id) !== assignmentId &&
            a.room_id !== null &&
            a.room_id !== undefined &&
            String(a.room_id) === String(room.id) &&
            Date.parse(a.start_time) < reqEnd &&
            Date.parse(a.end_time) > reqStart
        );
        if (draftOverlap) return false;
        const bookingOverlap = (targetDb.bookings || []).some(
          (b) =>
            (b.status || "confirmed") === "confirmed" &&
            b.room_id !== null &&
            b.room_id !== undefined &&
            String(b.room_id) === String(room.id) &&
            Date.parse(b.start_time) < reqEnd &&
            Date.parse(b.end_time) > reqStart
        );
        if (bookingOverlap) return false;
        const holdOverlap = (targetDb.holds || []).some(
          (h) =>
            h.room_id !== null &&
            h.room_id !== undefined &&
            String(h.room_id) === String(room.id) &&
            Date.parse(h.start_time) < reqEnd &&
            Date.parse(h.end_time) > reqStart
        );
        return !holdOverlap;
      })
      .sort(
        (a, b) =>
          String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()) ||
          Number(a.id) - Number(b.id)
      );
    return { rows };
  }
  if (normalized.includes("FROM interview_bookings")) {
    return { rows: targetDb.conflicts };
  }
  if (normalized.includes("FROM rooms")) {
    return { rows: targetDb.rooms || [] };
  }
  if (normalized.includes("SELECT u.id AS interviewer_id")) {
    return { rows: targetDb.interviewerAvailability };
  }

  // Schedule retrieval & history
  if (normalized.includes("FROM schedules") && normalized.includes("status = 'draft'") && normalized.includes("LIMIT 1")) {
    const drafts = targetDb.schedules
      .filter((s) => String(s.event_id) === String(values[0]) && s.status === "draft")
      .sort((a, b) => b.version - a.version);
    return { rows: drafts.slice(0, 1) };
  }
  if (normalized.includes("FROM schedules s JOIN events e ON e.id = s.event_id") && normalized.startsWith("SELECT s.status")) {
    const found = targetDb.schedules.find((s) => {
      const ev = targetDb.events.find((e) => String(e.id) === String(s.event_id));
      return (
        String(s.id) === String(values[0]) &&
        ev &&
        Number(ev.coordinator_id) === Number(values[1])
      );
    });
    return { rows: found ? [{ status: found.status }] : [] };
  }
  if (normalized.includes("FROM schedules s JOIN events e ON e.id = s.event_id")) {
    const found = targetDb.schedules.find((s) => {
      const ev = targetDb.events.find((e) => String(e.id) === String(s.event_id));
      return (
        String(s.id) === String(values[0]) &&
        ev &&
        Number(ev.coordinator_id) === Number(values[1])
      );
    });
    return { rows: found ? [found] : [] };
  }
  if (normalized.includes("FROM schedules") && normalized.includes("ORDER BY version DESC")) {
    const rows = targetDb.schedules
      .filter((s) => String(s.event_id) === String(values[0]))
      .sort((a, b) => b.version - a.version);
    return { rows };
  }
  if (normalized.includes("FROM schedule_assignments WHERE id = $1 AND schedule_id = $2")) {
    const found = targetDb.assignments.find(
      (a) => String(a.id) === String(values[0]) && String(a.schedule_id) === String(values[1])
    );
    return { rows: found ? [found] : [] };
  }
  if (normalized.includes("FROM schedule_assignments")) {
    const rows = targetDb.assignments
      .filter((a) => String(a.schedule_id) === String(values[0]))
      .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
      .map((a) => {
        const room = (targetDb.rooms || []).find(
          (r) => String(r.id) === String(a.room_id)
        );
        const interviewer = (targetDb.users || []).find(
          (u) => String(u.id) === String(a.interviewer_id)
        );
        return {
          ...a,
          room_name: room ? room.name : null,
          interviewer_name: interviewer ? interviewer.name : null,
        };
      });
    return { rows };
  }
  if (normalized.includes("FROM schedule_unscheduled")) {
    const rows = targetDb.unscheduled
      .filter((u) => String(u.schedule_id) === String(values[0]))
      .sort((a, b) => String(a.candidate_id).localeCompare(String(b.candidate_id)));
    return { rows };
  }
  if (normalized.startsWith("UPDATE schedules s SET status = 'discarded'")) {
    const release = await withMutex(rowLockChain, String(values[0]), () => {});
    try {
      const found = targetDb.schedules.find((s) => {
        const ev = targetDb.events.find((e) => String(e.id) === String(s.event_id));
        return (
          String(s.id) === String(values[0]) &&
          ev &&
          Number(ev.coordinator_id) === Number(values[1]) &&
          s.status === "draft"
        );
      });
      if (!found) {
        return { rows: [] };
      }
      found.status = "discarded";
      found.updated_at = new Date().toISOString();
      return { rows: [{ ...found }] };
    } finally {
      release();
    }
  }
  if (normalized.startsWith("DELETE FROM schedules")) {
    throw new Error("Physical DELETE from schedules is forbidden!");
  }

  throw new Error(`Unexpected query: ${normalized}`);
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  const app = express();
  app.use(express.json());
  app.use("/api/schedules", scheduleRoutes);
  app.use("/api/events", eventRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  resetDb();
  pool.query = (sql, values) => runReadQuery(sql, values, db);
  pool.connect = async () => {
    connectCount += 1;
    let released = false;
    let txSnapshot = null;
    const heldReleases = [];

    const releaseLocks = () => {
      while (heldReleases.length > 0) {
        heldReleases.pop()();
      }
    };

    return {
      query: async (sql, values = []) => {
        const normalized = sql.replace(/\s+/g, " ").trim();
        queryLog.push({ sql: normalized, values, tx: true });

        if (injectFailure && injectFailure.match(normalized)) {
          const err = injectFailure.error;
          if (injectFailure.once !== false) {
            injectFailure = null;
          }
          throw err;
        }

        if (normalized === "BEGIN") {
          txSnapshot = {
            schedules: db.schedules.map((r) => ({ ...r })),
            assignments: db.assignments.map((r) => ({ ...r })),
            unscheduled: db.unscheduled.map((r) => ({ ...r })),
            nextScheduleId: db.nextScheduleId,
            nextAssignmentId: db.nextAssignmentId,
            nextUnscheduledId: db.nextUnscheduledId,
          };
          return { rows: [] };
        }
        if (normalized === "COMMIT") {
          txSnapshot = null;
          releaseLocks();
          return { rows: [] };
        }
        if (normalized === "ROLLBACK") {
          if (txSnapshot) {
            db.schedules = txSnapshot.schedules;
            db.assignments = txSnapshot.assignments;
            db.unscheduled = txSnapshot.unscheduled;
            db.nextScheduleId = txSnapshot.nextScheduleId;
            db.nextAssignmentId = txSnapshot.nextAssignmentId;
            db.nextUnscheduledId = txSnapshot.nextUnscheduledId;
            txSnapshot = null;
          }
          releaseLocks();
          return { rows: [] };
        }
        if (normalized.includes("FROM events") && normalized.includes("FOR NO KEY UPDATE")) {
          const release = await withMutex(eventLockChain, String(values[0]), () => {});
          heldReleases.push(release);
          const rows = db.events.filter(
            (e) =>
              String(e.id) === String(values[0]) &&
              Number(e.coordinator_id) === Number(values[1]) &&
              e.is_active === true
          );
          return { rows: rows.map((e) => ({ id: e.id })) };
        }
        if (normalized.includes("COALESCE(MAX(version), 0) + 1")) {
          // Small yield so concurrent callers would collide without the event FOR UPDATE lock.
          await new Promise((resolve) => setTimeout(resolve, 10));
          const versions = db.schedules
            .filter((s) => String(s.event_id) === String(values[0]))
            .map((s) => s.version);
          return { rows: [{ next_version: versions.length === 0 ? 1 : Math.max(...versions) + 1 }] };
        }
        if (normalized.startsWith("INSERT INTO schedules")) {
          const nowIso = new Date().toISOString();
          const row = {
            id: String(db.nextScheduleId++),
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
          db.schedules.push(row);
          return { rows: [{ ...row }] };
        }
        if (normalized.includes("FROM schedules s JOIN events e ON e.id = s.event_id") && normalized.includes("FOR UPDATE OF s")) {
          const found = db.schedules.find((s) => {
            const ev = db.events.find((e) => String(e.id) === String(s.event_id));
            return (
              String(s.id) === String(values[0]) &&
              ev &&
              Number(ev.coordinator_id) === Number(values[1])
            );
          });
          return { rows: found ? [{ id: found.id, status: found.status }] : [] };
        }
        if (normalized.includes("FROM schedule_assignments") && normalized.includes("FOR UPDATE")) {
          const found = db.assignments.find(
            (a) => String(a.id) === String(values[0]) && String(a.schedule_id) === String(values[1])
          );
          if (!found) {
            return { rows: [] };
          }
          const interviewer = (db.users || []).find(
            (u) => String(u.id) === String(found.interviewer_id)
          );
          return {
            rows: [
              {
                ...found,
                interviewer_name: interviewer ? interviewer.name : null,
              },
            ],
          };
        }
        if (normalized.includes("FROM rooms WHERE id = $1 FOR SHARE")) {
          const found = (db.rooms || []).find((r) => String(r.id) === String(values[0]));
          return { rows: found ? [{ id: found.id, name: found.name }] : [] };
        }
        if (normalized.includes("FROM schedule_assignments sa") && normalized.includes("UNION ALL")) {
          const scheduleId = String(values[0]);
          const assignmentId = String(values[1]);
          const roomId = String(values[2]);
          const reqStart = Date.parse(values[3]);
          const reqEnd = Date.parse(values[4]);
          const hasDraftConflict = db.assignments.some(
            (a) =>
              String(a.schedule_id) === scheduleId &&
              String(a.id) !== assignmentId &&
              a.room_id !== null &&
              a.room_id !== undefined &&
              String(a.room_id) === roomId &&
              Date.parse(a.start_time) < reqEnd &&
              Date.parse(a.end_time) > reqStart
          );
          const hasBookingConflict = (db.bookings || []).some(
            (b) =>
              (b.status || "confirmed") === "confirmed" &&
              b.room_id !== null &&
              b.room_id !== undefined &&
              String(b.room_id) === roomId &&
              Date.parse(b.start_time) < reqEnd &&
              Date.parse(b.end_time) > reqStart
          );
          const hasHoldConflict = (db.holds || []).some(
            (h) =>
              h.room_id !== null &&
              h.room_id !== undefined &&
              String(h.room_id) === roomId &&
              Date.parse(h.start_time) < reqEnd &&
              Date.parse(h.end_time) > reqStart
          );
          return {
            rows: hasDraftConflict || hasBookingConflict || hasHoldConflict ? [{ "?column?": 1 }] : [],
          };
        }
        if (normalized.startsWith("UPDATE schedule_assignments SET room_id = $1")) {
          const idx = db.assignments.findIndex(
            (a) => String(a.id) === String(values[1]) && String(a.schedule_id) === String(values[2])
          );
          if (idx < 0) return { rows: [] };
          db.assignments[idx] = {
            ...db.assignments[idx],
            room_id: values[0] === null ? null : String(values[0]),
          };
          return { rows: [{ ...db.assignments[idx] }] };
        }
        if (normalized.includes("FROM rooms") && normalized.includes("FOR SHARE")) {
          const requestedIds = new Set((values[0] || []).map((id) => String(id)));
          const rows = (db.rooms || [])
            .filter((r) => requestedIds.has(String(r.id)))
            .map((r) => ({ id: r.id }));
          return { rows };
        }
        if (normalized.includes("FROM interviewer_availability") && normalized.includes("FOR SHARE")) {
          const reqStart = Date.parse(values[1]);
          const reqEnd = Date.parse(values[2]);
          const rows = db.interviewerAvailability.filter(
            (row) =>
              String(row.interviewer_id) === String(values[0]) &&
              Date.parse(row.start_time) <= reqStart &&
              Date.parse(row.end_time) >= reqEnd
          );
          return { rows: rows.map((r) => ({ id: r.id })) };
        }
        if (normalized.startsWith("INSERT INTO schedule_assignments")) {
          const row = {
            id: String(db.nextAssignmentId++),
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
          db.assignments.push(row);
          return { rows: [{ ...row }] };
        }
        if (normalized.startsWith("INSERT INTO schedule_unscheduled")) {
          const row = {
            id: String(db.nextUnscheduledId++),
            schedule_id: String(values[0]),
            event_id: String(values[1]),
            candidate_id: String(values[2]),
            round_id: values[3],
            reason_code: values[4],
            message: values[5],
            created_at: new Date().toISOString(),
          };
          db.unscheduled.push(row);
          return { rows: [{ ...row }] };
        }
        throw new Error(`Unexpected tx query: ${normalized}`);
      },
      release: (err) => {
        if (released) {
          throw new Error("Client released twice!");
        }
        released = true;
        releaseCalls.push(err);
        releaseLocks();
      },
    };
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

test("successful generation persists draft in strict lock order and preserves response fields", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  const response = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.status, "success");
  assert.equal(body.draftStatus, "draft");
  assert.equal(body.scheduleId, "1");
  assert.equal(body.eventId, "5");
  assert.equal(body.version, 1);
  assert.ok(body.createdAt);
  assert.ok(body.updatedAt);
  assert.equal(body.schedule.length, 1);
  assert.deepEqual(body.unscheduled, []);
  assert.deepEqual(body.errors, []);

  assert.equal(db.schedules.length, 1);
  assert.equal(db.assignments.length, 1);
  assert.equal(db.assignments[0].availability_id, "101");
  assert.equal(db.unscheduled.length, 0);

  const txSql = queryLog.filter((q) => q.tx).map((q) => q.sql);
  assert.equal(txSql[0], "BEGIN");
  assert.match(txSql[1], /FROM events.*FOR NO KEY UPDATE/);
  assert.match(txSql[2], /COALESCE\(MAX\(version\), 0\) \+ 1/);
  assert.match(txSql[3], /^INSERT INTO schedules/);
  assert.match(txSql[4], /FROM interviewer_availability.*FOR SHARE/);
  assert.match(txSql[5], /^INSERT INTO schedule_assignments/);
  assert.equal(txSql[6], "COMMIT");
});

test("partial and fully unschedulable generations persist both assignments and unscheduled rows", async () => {
  db.candidates.push({
    event_id: "5",
    candidate_id: 22,
    start_time: null,
    end_time: null,
  });
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  const partialRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  const partialBody = await partialRes.json();
  assert.equal(partialRes.status, 200);
  assert.equal(partialBody.status, "partial");
  assert.equal(partialBody.version, 1);
  assert.equal(db.assignments.length, 1);
  assert.equal(db.unscheduled.length, 1);
  assert.equal(db.unscheduled[0].reason_code, "NO_AVAILABILITY");

  db.candidates = [
    { event_id: "5", candidate_id: 21, start_time: null, end_time: null },
  ];
  const unschedRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  const unschedBody = await unschedRes.json();
  assert.equal(unschedRes.status, 200);
  assert.equal(unschedBody.status, "unschedulable");
  assert.equal(unschedBody.version, 2);
  assert.equal(db.schedules.length, 2);
  assert.equal(db.unscheduled.filter((u) => u.schedule_id === "2").length, 1);
});

test("solver errors and invalid responses do not persist any draft", async () => {
  mockSolver(
    {
      status: "error",
      message: "Solver failed.",
      schedule: [],
      unscheduled: [],
      errors: [{ code: "SOLVER_FAILURE", message: "boom" }],
    },
    { ok: true, status: 200 }
  );
  const errRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(errRes.status, 200);
  assert.equal((await errRes.json()).status, "error");
  assert.equal(connectCount, 0);
  assert.equal(db.schedules.length, 0);

  mockSolver({
    status: "success",
    message: "Invalid candidate.",
    schedule: [{
      candidateId: "999",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });
  const badRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(badRes.status, 502);
  assert.equal(connectCount, 0);
  assert.equal(db.schedules.length, 0);
});

test("missing or ambiguous covering availability rolls back with 409 and persists nothing", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  // Remove covering availability between solver run and persistence.
  db.interviewerAvailability = [
    {
      id: "101",
      interviewer_id: 31,
      start_time: new Date("2027-01-04T09:00:00Z"),
      end_time: new Date("2027-01-04T09:20:00Z"),
    },
  ];
  const origQuery = pool.query;
  try {
    pool.query = async (sql, values) => {
      if (sql.includes("SELECT u.id AS interviewer_id")) {
        return {
          rows: [{
            id: "101",
            interviewer_id: 31,
            start_time: new Date("2027-01-04T09:00:00Z"),
            end_time: new Date("2027-01-04T12:00:00Z"),
          }],
        };
      }
      return origQuery(sql, values);
    };

    const missingRes = await request("POST", "/api/schedules/generate", {
      token: tokenFor(1),
      body: { eventId: "5" },
    });
    assert.equal(missingRes.status, 409);
    assert.equal((await missingRes.json()).errors[0].code, "AVAILABILITY_CONFLICT");
    assert.equal(db.schedules.length, 0);
    assert.equal(db.assignments.length, 0);

    // Ambiguous (>1 covering rows) also aborts transaction cleanly.
    db.interviewerAvailability = [
      {
        id: "101",
        interviewer_id: 31,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
      },
      {
        id: "102",
        interviewer_id: 31,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
      },
    ];
    const ambigRes = await request("POST", "/api/schedules/generate", {
      token: tokenFor(1),
      body: { eventId: "5" },
    });
    assert.equal(ambigRes.status, 409);
    assert.equal((await ambigRes.json()).errors[0].code, "AVAILABILITY_CONFLICT");
    assert.equal(db.schedules.length, 0);
    assert.equal(db.assignments.length, 0);
  } finally {
    pool.query = origQuery;
  }
});

test("database insert failure rolls back the entire draft transaction", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
    error: Object.assign(new Error("simulated insert failure"), { code: "XX000" }),
  };

  const res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(res.status, 500);
  assert.equal(db.schedules.length, 0);
  assert.equal(db.assignments.length, 0);
  assert.ok(queryLog.some((q) => q.tx && q.sql === "ROLLBACK"));
});

test("concurrent generation requests allocate distinct sequential versions", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  const [first, second] = await Promise.all([
    request("POST", "/api/schedules/generate", { token: tokenFor(1), body: { eventId: "5" } }),
    request("POST", "/api/schedules/generate", { token: tokenFor(1), body: { eventId: "5" } }),
  ]);
  const firstBody = await first.json();
  const secondBody = await second.json();

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.deepEqual([firstBody.version, secondBody.version].sort(), [1, 2]);
  assert.equal(db.schedules.length, 2);
});

test("unique version violation maps to 409 SCHEDULE_VERSION_CONFLICT only for version constraint", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedules"),
    error: Object.assign(new Error("duplicate key"), {
      code: "23505",
      constraint: "schedules_event_version_key",
    }),
  };
  const versionRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(versionRes.status, 409);
  assert.equal((await versionRes.json()).errors[0].code, "SCHEDULE_VERSION_CONFLICT");
  assert.equal(db.schedules.length, 0);

  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
    error: Object.assign(new Error("duplicate child"), {
      code: "23505",
      constraint: "schedule_assignments_candidate_round_key",
    }),
  };
  const dupChildRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(dupChildRes.status, 409);
  assert.equal((await dupChildRes.json()).errors[0].code, "SCHEDULE_DUPLICATE_ENTRY");
  assert.equal(db.schedules.length, 0);

  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
    error: Object.assign(new Error("other unique"), {
      code: "23505",
      constraint: "some_other_unique_key",
    }),
  };
  const otherUniqueRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(otherUniqueRes.status, 409);
  assert.equal((await otherUniqueRes.json()).errors[0].code, "SCHEDULE_CONFLICT");

  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
    error: Object.assign(new Error("overlap"), {
      code: "23P01",
      constraint: "schedule_assignments_interviewer_no_overlap",
    }),
  };
  const overlapRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(overlapRes.status, 409);
  assert.equal((await overlapRes.json()).errors[0].code, "SCHEDULE_OVERLAP_CONFLICT");
  assert.equal(db.schedules.length, 0);
});

test("latest draft, get by ID, and history enforce authorization, ordering, and metadata-only listing", async () => {
  // Empty history returns 200 [] and no draft returns 404.
  const emptyHistory = await request("GET", "/api/events/5/schedules", {
    token: tokenFor(1),
  });
  assert.equal(emptyHistory.status, 200);
  assert.deepEqual((await emptyHistory.json()).schedules, []);

  const noDraft = await request("GET", "/api/events/5/schedules/latest", {
    token: tokenFor(1),
  });
  assert.equal(noDraft.status, 404);
  assert.equal((await noDraft.json()).error.code, "DRAFT_NOT_FOUND");

  const nowIso = "2027-01-01T00:00:00.000Z";
  db.schedules = [
    {
      id: "1", event_id: "5", created_by: 1, status: "discarded",
      solver_status: "partial", message: "v1", version: 1,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "2", event_id: "5", created_by: 1, status: "draft",
      solver_status: "success", message: "v2", version: 2,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "3", event_id: "5", created_by: 1, status: "published",
      solver_status: "success", message: "v3", version: 3,
      published_at: nowIso, published_by: 1, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "4", event_id: "6", created_by: 2, status: "draft",
      solver_status: "success", message: "other", version: 1,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
  ];
  db.assignments = [{
    id: "10", schedule_id: "2", event_id: "5", round_id: "screen",
    candidate_id: "21", interviewer_id: "31", availability_id: "101",
    start_time: "2027-01-04T09:00:00.000Z", end_time: "2027-01-04T09:30:00.000Z",
    created_at: nowIso,
  }];
  db.unscheduled = [{
    id: "20", schedule_id: "2", event_id: "5", round_id: "screen",
    candidate_id: "22", reason_code: "NO_AVAILABILITY", message: "none",
    created_at: nowIso,
  }];

  // Latest draft returns v2 (not published v3, not discarded v1).
  const latestRes = await request("GET", "/api/events/5/schedules/latest", {
    token: tokenFor(1),
  });
  const latestBody = await latestRes.json();
  assert.equal(latestRes.status, 200);
  assert.equal(latestBody.schedule.id, "2");
  assert.equal(latestBody.schedule.version, 2);
  assert.equal(latestBody.schedule.assignments.length, 1);
  assert.equal(latestBody.schedule.assignments[0].availabilityId, "101");
  assert.equal(latestBody.schedule.unscheduled.length, 1);

  // Get by ID works for owned schedule and rejects unknown/unauthorized/invalid.
  const byIdRes = await request("GET", "/api/schedules/2", { token: tokenFor(1) });
  assert.equal(byIdRes.status, 200);
  assert.equal((await byIdRes.json()).schedule.id, "2");

  const unknownRes = await request("GET", "/api/schedules/999", { token: tokenFor(1) });
  assert.equal(unknownRes.status, 404);

  const otherCoordRes = await request("GET", "/api/schedules/4", { token: tokenFor(1) });
  assert.equal(otherCoordRes.status, 404);

  const otherEventLatest = await request("GET", "/api/events/6/schedules/latest", {
    token: tokenFor(1),
  });
  assert.equal(otherEventLatest.status, 404);

  const invalidIdRes = await request("GET", "/api/schedules/abc", { token: tokenFor(1) });
  assert.equal(invalidIdRes.status, 400);

  // History returns all statuses descending and never queries child tables.
  queryLog = [];
  const historyRes = await request("GET", "/api/events/5/schedules", {
    token: tokenFor(1),
  });
  const historyBody = await historyRes.json();
  assert.equal(historyRes.status, 200);
  assert.deepEqual(
    historyBody.schedules.map((s) => [s.version, s.status]),
    [[3, "published"], [2, "draft"], [1, "discarded"]]
  );
  assert.ok(historyBody.schedules.every((s) => !("assignments" in s) && !("unscheduled" in s)));
  assert.ok(queryLog.every((q) => !q.sql.includes("schedule_assignments") && !q.sql.includes("schedule_unscheduled")));

  // RBAC: non-coordinator cannot access schedule endpoints.
  const candRes = await request("GET", "/api/events/5/schedules", {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(candRes.status, 403);
});

test("discard soft-discards drafts, preserves child rows, rejects non-drafts, and handles concurrency", async () => {
  const nowIso = "2027-01-01T00:00:00.000Z";
  db.schedules = [
    {
      id: "1", event_id: "5", created_by: 1, status: "draft",
      solver_status: "success", message: "v1", version: 1,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "2", event_id: "5", created_by: 1, status: "published",
      solver_status: "success", message: "v2", version: 2,
      published_at: nowIso, published_by: 1, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "3", event_id: "5", created_by: 1, status: "superseded",
      solver_status: "success", message: "v3", version: 3,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
    {
      id: "4", event_id: "6", created_by: 2, status: "draft",
      solver_status: "success", message: "other", version: 1,
      published_at: null, published_by: null, created_at: nowIso, updated_at: nowIso,
    },
  ];
  db.assignments = [{
    id: "10", schedule_id: "1", event_id: "5", round_id: "screen",
    candidate_id: "21", interviewer_id: "31", availability_id: "101",
    start_time: "2027-01-04T09:00:00.000Z", end_time: "2027-01-04T09:30:00.000Z",
    created_at: nowIso,
  }];

  // Concurrent discard on the same draft: exactly one 200 and one 409.
  const [d1, d2] = await Promise.all([
    request("DELETE", "/api/schedules/1", { token: tokenFor(1) }),
    request("DELETE", "/api/schedules/1", { token: tokenFor(1) }),
  ]);
  assert.deepEqual([d1.status, d2.status].sort(), [200, 409]);
  assert.equal(db.schedules.find((s) => s.id === "1").status, "discarded");
  assert.equal(db.assignments.length, 1);

  // Already discarded returns 409.
  const again = await request("DELETE", "/api/schedules/1", { token: tokenFor(1) });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error.code, "SCHEDULE_NOT_DISCARDABLE");

  // Published and superseded return 409.
  assert.equal((await request("DELETE", "/api/schedules/2", { token: tokenFor(1) })).status, 409);
  assert.equal((await request("DELETE", "/api/schedules/3", { token: tokenFor(1) })).status, 409);

  // Other coordinator or unknown returns 404.
  assert.equal((await request("DELETE", "/api/schedules/4", { token: tokenFor(1) })).status, 404);
  assert.equal((await request("DELETE", "/api/schedules/999", { token: tokenFor(1) })).status, 404);

  // Child rows remain retrievable after soft-discard.
  const readAfter = await request("GET", "/api/schedules/1", { token: tokenFor(1) });
  assert.equal(readAfter.status, 200);
  const readBody = await readAfter.json();
  assert.equal(readBody.schedule.status, "discarded");
  assert.equal(readBody.schedule.assignments.length, 1);
});

test("event deactivated before persistence aborts transaction with 404 and saves nothing", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  // Deactivate the event right when the solver completes (before BEGIN/FOR UPDATE).
  global.fetch = async () => {
    db.events[0].is_active = false;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "success",
        message: "All required interviews were scheduled.",
        schedule: [{
          candidateId: "21",
          interviewerId: "31",
          roundId: "screen",
          startTime: "2027-01-04T09:00:00Z",
          endTime: "2027-01-04T09:30:00Z",
        }],
        unscheduled: [],
        errors: [],
      }),
    };
  };

  const res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).errors[0].code, "EVENT_NOT_FOUND");
  assert.equal(db.schedules.length, 0);
  assert.ok(queryLog.some((q) => q.tx && q.sql === "ROLLBACK"));
});

test("sub-millisecond availability bounds round inward so solver output fits exact DB range", async () => {
  const { parseTimestampMicros } = require("../src/utils/intervals");
  let capturedRequest;
  db.interviewerAvailability = [
    {
      id: "101",
      interviewer_id: 31,
      start_time: new Date("2027-01-04T09:00:00.000Z"), // truncated JS Date
      end_time: new Date("2027-01-04T12:00:00.000Z"),
      start_time_exact: "2027-01-04 09:00:00.000500+00", // actual PG microsecond value
      end_time_exact: "2027-01-04 12:00:00.000500+00",
    },
  ];
  db.candidates = [
    {
      event_id: "5",
      candidate_id: 21,
      start_time: new Date("2027-01-04T09:00:00.000Z"),
      end_time: new Date("2027-01-04T12:00:00.000Z"),
      start_time_exact: "2027-01-04 09:00:00.000200+00",
      end_time_exact: "2027-01-04 12:00:00.000800+00",
    },
  ];

  // Override mock pool.connect availability check to compare exact microseconds (like PostgreSQL tstzrange).
  const prevConnect = pool.connect;
  pool.connect = async () => {
    const client = await prevConnect();
    const prevQuery = client.query;
    client.query = async (sql, values = []) => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      if (normalized.includes("FROM interviewer_availability") && normalized.includes("FOR SHARE")) {
        const reqStartUs = parseTimestampMicros(values[1]);
        const reqEndUs = parseTimestampMicros(values[2]);
        const rows = db.interviewerAvailability.filter((row) => {
          const rowStartUs = parseTimestampMicros(row.start_time_exact ?? row.start_time);
          const rowEndUs = parseTimestampMicros(row.end_time_exact ?? row.end_time);
          return (
            String(row.interviewer_id) === String(values[0]) &&
            rowStartUs <= reqStartUs &&
            rowEndUs >= reqEndUs
          );
        });
        return { rows: rows.map((r) => ({ id: r.id })) };
      }
      return prevQuery(sql, values);
    };
    return client;
  };

  try {
    global.fetch = async (_url, options) => {
      capturedRequest = JSON.parse(options.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "success",
          message: "All required interviews were scheduled.",
          schedule: [{
            candidateId: "21",
            interviewerId: "31",
            roundId: "screen",
            startTime: "2027-01-04T09:05:00Z",
            endTime: "2027-01-04T09:35:00Z",
          }],
          unscheduled: [],
          errors: [],
        }),
      };
    };

    const res = await request("POST", "/api/schedules/generate", {
      token: tokenFor(1),
      body: { eventId: "5" },
    });
    assert.equal(res.status, 200);
    assert.equal(
      capturedRequest.interviewers[0].availabilityIntervals[0].startTime,
      "2027-01-04T09:00:00.001Z"
    );
    assert.equal(
      capturedRequest.interviewers[0].availabilityIntervals[0].endTime,
      "2027-01-04T12:00:00.000Z"
    );
    assert.equal(
      capturedRequest.candidates[0].availabilityIntervals[0].startTime,
      "2027-01-04T09:00:00.001Z"
    );
    assert.equal(
      capturedRequest.candidates[0].availabilityIntervals[0].endTime,
      "2027-01-04T12:00:00.000Z"
    );
    assert.equal(db.assignments.length, 1);
    assert.equal(db.assignments[0].availability_id, "101");
  } finally {
    pool.connect = prevConnect;
  }
});

test("multiple assignments lock interviewer_availability in deterministic order", async () => {
  db.rounds = [
    { event_id: "5", round_id: "r1", round_order: 1, duration_minutes: 30, required_skills: ["JavaScript"] },
    { event_id: "5", round_id: "r2", round_order: 2, duration_minutes: 30, required_skills: ["JavaScript"] },
  ];
  db.candidates.push({
    event_id: "5",
    candidate_id: 22,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
  });
  db.interviewers.push({ interviewer_id: 32, skill_tags: ["JavaScript"] });
  db.interviewerAvailability.push({
    id: "102",
    interviewer_id: 32,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
  });

  // Intentionally unsorted solver response: interviewer 32 first, then 31 @ 10:00, then 31 @ 09:00.
  mockSolver({
    status: "partial",
    message: "A partial schedule was generated.",
    schedule: [
      {
        candidateId: "21",
        interviewerId: "32",
        roundId: "r1",
        startTime: "2027-01-04T09:00:00Z",
        endTime: "2027-01-04T09:30:00Z",
      },
      {
        candidateId: "22",
        interviewerId: "31",
        roundId: "r2",
        startTime: "2027-01-04T10:00:00Z",
        endTime: "2027-01-04T10:30:00Z",
      },
      {
        candidateId: "22",
        interviewerId: "31",
        roundId: "r1",
        startTime: "2027-01-04T09:00:00Z",
        endTime: "2027-01-04T09:30:00Z",
      },
    ],
    unscheduled: [{
      candidateId: "21",
      roundId: "r2",
      reasonCode: "RESOURCE_CONFLICT",
      message: "conflict",
    }],
    errors: [],
  });

  const res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(res.status, 200);
  const availLocks = queryLog
    .filter((q) => q.tx && q.sql.includes("FROM interviewer_availability") && q.sql.includes("FOR SHARE"))
    .map((q) => [String(q.values[0]), q.values[1]]);
  assert.deepEqual(availLocks, [
    ["31", "2027-01-04T09:00:00Z"],
    ["31", "2027-01-04T10:00:00Z"],
    ["32", "2027-01-04T09:00:00Z"],
  ]);
});

test("client.release is called on commit, normal rollback, and broken rollback without masking original error", async () => {
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [{
      candidateId: "21",
      interviewerId: "31",
      roundId: "screen",
      startTime: "2027-01-04T09:00:00Z",
      endTime: "2027-01-04T09:30:00Z",
    }],
    unscheduled: [],
    errors: [],
  });

  // 1. Commit releases healthy client (undefined error arg).
  const okRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(releaseCalls, [undefined]);

  // 2. Normal rollback releases healthy client (undefined error arg).
  releaseCalls = [];
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
    error: Object.assign(new Error("insert boom"), { code: "XX000" }),
  };
  const rbRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1),
    body: { eventId: "5" },
  });
  assert.equal(rbRes.status, 500);
  assert.deepEqual(releaseCalls, [undefined]);

  // 3. Failed rollback passes rollback error to client.release(err) while keeping original error.
  releaseCalls = [];
  const rollbackErr = Object.assign(new Error("connection dropped"), { code: "08006" });
  const prevConnect = pool.connect;
  pool.connect = async () => {
    const client = await prevConnect();
    const prevQuery = client.query;
    client.query = async (sql, values = []) => {
      if (sql.trim() === "ROLLBACK") {
        throw rollbackErr;
      }
      return prevQuery(sql, values);
    };
    return client;
  };
  try {
    injectFailure = {
      match: (sql) => sql.startsWith("INSERT INTO schedule_assignments"),
      error: Object.assign(new Error("original insert error"), { code: "22P02" }),
    };
    const brokenRes = await request("POST", "/api/schedules/generate", {
      token: tokenFor(1),
      body: { eventId: "5" },
    });
    assert.equal(brokenRes.status, 500);
    assert.equal(releaseCalls.length, 1);
    assert.equal(releaseCalls[0], rollbackErr);
  } finally {
    pool.connect = prevConnect;
  }
});

test("discard maps database 23514 trigger rejection to 409 SCHEDULE_NOT_DISCARDABLE", async () => {
  injectFailure = {
    match: (sql) => sql.startsWith("UPDATE schedules s SET status = 'discarded'"),
    error: Object.assign(new Error("trigger rejected"), { code: "23514" }),
  };
  const res = await request("DELETE", "/api/schedules/1", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "SCHEDULE_NOT_DISCARDABLE");
});

test("invalid, unknown, and unowned IDs are rejected across latest, history, and discard endpoints", async () => {
  assert.equal((await request("GET", "/api/events/abc/schedules/latest", { token: tokenFor(1) })).status, 400);
  assert.equal((await request("GET", "/api/events/999/schedules/latest", { token: tokenFor(1) })).status, 404);
  assert.equal((await request("GET", "/api/events/6/schedules/latest", { token: tokenFor(1) })).status, 404);

  assert.equal((await request("GET", "/api/events/abc/schedules", { token: tokenFor(1) })).status, 400);
  assert.equal((await request("GET", "/api/events/999/schedules", { token: tokenFor(1) })).status, 404);
  assert.equal((await request("GET", "/api/events/6/schedules", { token: tokenFor(1) })).status, 404);

  assert.equal((await request("DELETE", "/api/schedules/abc", { token: tokenFor(1) })).status, 400);
  assert.equal((await request("DELETE", "/api/schedules/0", { token: tokenFor(1) })).status, 400);
});

test("invalid coordinator IDs return 401 INVALID_TOKEN across all 5 endpoints with zero DB queries", async () => {
  const badIds = [undefined, null, 0, -5, 1.5, "abc", "05", "2147483648"];
  for (const badId of badIds) {
    const token = tokenFor(badId, "coordinator");
    queryLog = [];
    connectCount = 0;

    const genRes = await request("POST", "/api/schedules/generate", {
      token,
      body: { eventId: "5" },
    });
    assert.equal(genRes.status, 401);
    assert.equal((await genRes.json()).errors[0].code, "INVALID_TOKEN");

    const latestRes = await request("GET", "/api/events/5/schedules/latest", { token });
    assert.equal(latestRes.status, 401);
    assert.equal((await latestRes.json()).error.code, "INVALID_TOKEN");

    const byIdRes = await request("GET", "/api/schedules/1", { token });
    assert.equal(byIdRes.status, 401);
    assert.equal((await byIdRes.json()).error.code, "INVALID_TOKEN");

    const histRes = await request("GET", "/api/events/5/schedules", { token });
    assert.equal(histRes.status, 401);
    assert.equal((await histRes.json()).error.code, "INVALID_TOKEN");

    const delRes = await request("DELETE", "/api/schedules/1", { token });
    assert.equal(delRes.status, 401);
    assert.equal((await delRes.json()).error.code, "INVALID_TOKEN");

    assert.equal(queryLog.length, 0);
    assert.equal(connectCount, 0);
  }
});

test("persists room_id and returns roomId and roomName on generation and retrieval without N+1 queries", async () => {
  db.rooms = [{ id: 9, name: "Room Alpha" }];
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [
      {
        candidateId: "21",
        roundId: "screen",
        interviewerId: "31",
        roomId: "9",
        startTime: "2027-01-04T09:00:00.000Z",
        endTime: "2027-01-04T09:30:00.000Z",
      },
    ],
    unscheduled: [],
    errors: [],
  });

  const genRes = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const genBody = await genRes.json();

  assert.equal(genRes.status, 200);
  assert.equal(genBody.schedule[0].roomId, "9");
  assert.equal(genBody.schedule[0].roomName, "Room Alpha");
  assert.equal(db.assignments.length, 1);
  assert.equal(db.assignments[0].room_id, "9");

  queryLog.length = 0;
  const latestRes = await request("GET", "/api/events/5/schedules/latest", {
    token: tokenFor(1, "coordinator"),
  });
  const latestBody = await latestRes.json();
  assert.equal(latestRes.status, 200);
  assert.equal(latestBody.schedule.assignments[0].roomId, "9");
  assert.equal(latestBody.schedule.assignments[0].roomName, "Room Alpha");

  const byIdRes = await request("GET", `/api/schedules/${genBody.scheduleId}`, {
    token: tokenFor(1, "coordinator"),
  });
  const byIdBody = await byIdRes.json();
  assert.equal(byIdRes.status, 200);
  assert.equal(byIdBody.schedule.assignments[0].roomId, "9");
  assert.equal(byIdBody.schedule.assignments[0].roomName, "Room Alpha");

  // Single JOIN query for assignments+rooms per retrieval (no separate room lookup queries).
  const assignmentQueries = queryLog.filter((q) => q.sql.includes("FROM schedule_assignments"));
  assert.equal(assignmentQueries.length, 2);
  assert.ok(assignmentQueries.every((q) => q.sql.includes("LEFT JOIN rooms")));
  assert.equal(queryLog.filter((q) => q.sql.includes("SELECT id, name FROM rooms")).length, 0);
});

test("persists multiple non-overlapping assignments using the same room", async () => {
  db.rooms = [{ id: 9, name: "Room Alpha" }];
  db.candidates.push({
    event_id: "5",
    candidate_id: 22,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
  });
  mockSolver({
    status: "success",
    message: "All required interviews were scheduled.",
    schedule: [
      {
        candidateId: "21",
        roundId: "screen",
        interviewerId: "31",
        roomId: "9",
        startTime: "2027-01-04T09:00:00.000Z",
        endTime: "2027-01-04T09:30:00.000Z",
      },
      {
        candidateId: "22",
        roundId: "screen",
        interviewerId: "31",
        roomId: "9",
        startTime: "2027-01-04T09:30:00.000Z",
        endTime: "2027-01-04T10:00:00.000Z",
      },
    ],
    unscheduled: [],
    errors: [],
  });

  const res = await request("POST", "/api/schedules/generate", {
    token: tokenFor(1, "coordinator"),
    body: { eventId: "5" },
  });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(db.assignments.length, 2);
  assert.deepEqual(
    db.assignments.map((a) => a.room_id),
    ["9", "9"]
  );
  assert.deepEqual(
    body.schedule.map((a) => a.roomName),
    ["Room Alpha", "Room Alpha"]
  );
});

test("rejects invalid or missing roomId during draft persistence and rolls back cleanly", async () => {
  const { persistDraftSchedule } = require("../src/services/schedulePersistenceService");

  db.rooms = [{ id: 9, name: "Room Alpha" }];
  await assert.rejects(
    () =>
      persistDraftSchedule(pool, {
        eventId: "5",
        coordinatorId: 1,
        allowedRoomIds: ["9"],
        response: {
          status: "success",
          message: "All required interviews were scheduled.",
          schedule: [
            {
              candidateId: "21",
              roundId: "screen",
              interviewerId: "31",
              roomId: "999",
              startTime: "2027-01-04T09:00:00.000Z",
              endTime: "2027-01-04T09:30:00.000Z",
            },
          ],
          unscheduled: [],
        },
      }),
    (err) => err.statusCode === 409 && err.code === "ROOM_CONFLICT"
  );
  assert.equal(db.schedules.length, 0);
  assert.equal(db.assignments.length, 0);

  // Also reject when roomId was in allowedRoomIds at read time, but deleted before TX lock.
  db.rooms = [];
  await assert.rejects(
    () =>
      persistDraftSchedule(pool, {
        eventId: "5",
        coordinatorId: 1,
        allowedRoomIds: ["9"],
        response: {
          status: "success",
          message: "All required interviews were scheduled.",
          schedule: [
            {
              candidateId: "21",
              roundId: "screen",
              interviewerId: "31",
              roomId: "9",
              startTime: "2027-01-04T09:00:00.000Z",
              endTime: "2027-01-04T09:30:00.000Z",
            },
          ],
          unscheduled: [],
        },
      }),
    (err) => err.statusCode === 409 && err.code === "ROOM_CONFLICT"
  );
  assert.equal(db.schedules.length, 0);
  assert.equal(db.assignments.length, 0);
});

test("available-rooms excludes overlapping draft assignments, bookings, and holds while keeping own and adjacent rooms", async () => {
  db.rooms = [
    { id: 1, name: "Alpha", location: "Floor 1", capacity: 4 },
    { id: 2, name: "Beta", location: "Floor 2", capacity: 6 },
    { id: 3, name: "Gamma", location: "Floor 3", capacity: 2 },
    { id: 4, name: "Delta", location: "Floor 4", capacity: 8 },
  ];
  db.schedules.push({
    id: "1",
    event_id: "5",
    created_by: 1,
    status: "draft",
    solver_status: "success",
    message: "ok",
    version: 1,
    published_at: null,
    published_by: null,
    created_at: "2027-01-01T00:00:00.000Z",
    updated_at: "2027-01-01T00:00:00.000Z",
  });
  db.assignments.push(
    {
      id: "10",
      schedule_id: "1",
      event_id: "5",
      round_id: "screen",
      candidate_id: "21",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "1",
      start_time: "2027-01-04T09:00:00.000Z",
      end_time: "2027-01-04T09:30:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    },
    {
      // Overlaps 09:00-09:30 in room 2
      id: "11",
      schedule_id: "1",
      event_id: "5",
      round_id: "tech",
      candidate_id: "22",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "2",
      start_time: "2027-01-04T09:15:00.000Z",
      end_time: "2027-01-04T09:45:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    },
    {
      // Adjacent [09:30, 10:00) in room 4 — half-open interval does NOT overlap [09:00, 09:30)
      id: "12",
      schedule_id: "1",
      event_id: "5",
      round_id: "final",
      candidate_id: "23",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "4",
      start_time: "2027-01-04T09:30:00.000Z",
      end_time: "2027-01-04T10:00:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    }
  );
  // Confirmed booking in room 3 overlapping [09:00, 09:30)
  db.bookings = [
    {
      id: "50",
      room_id: "3",
      status: "confirmed",
      start_time: "2027-01-04T08:45:00.000Z",
      end_time: "2027-01-04T09:15:00.000Z",
    },
  ];
  // Active hold in room 4 is adjacent [08:30, 09:00), so room 4 remains free
  db.holds = [
    {
      id: "60",
      room_id: "4",
      start_time: "2027-01-04T08:30:00.000Z",
      end_time: "2027-01-04T09:00:00.000Z",
    },
  ];

  const res = await request(
    "GET",
    "/api/schedules/1/assignments/10/available-rooms",
    { token: tokenFor(1, "coordinator") }
  );
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.scheduleId, "1");
  assert.equal(body.assignmentId, "10");
  assert.equal(body.currentRoomId, "1");
  assert.deepEqual(
    body.rooms.map((r) => ({ id: r.id, name: r.name, capacity: r.capacity })),
    [
      { id: "1", name: "Alpha", capacity: 4 },
      { id: "4", name: "Delta", capacity: 8 },
    ]
  );

  // Active hold overlapping [09:00, 09:30) in room 4 excludes room 4
  db.holds.push({
    id: "61",
    room_id: "4",
    start_time: "2027-01-04T09:00:00.000Z",
    end_time: "2027-01-04T09:30:00.000Z",
  });
  const resAfterHold = await request(
    "GET",
    "/api/schedules/1/assignments/10/available-rooms",
    { token: tokenFor(1, "coordinator") }
  );
  const bodyAfterHold = await resAfterHold.json();
  assert.deepEqual(
    bodyAfterHold.rooms.map((r) => r.id),
    ["1"]
  );
});

test("available-rooms and room update enforce coordinator ownership, draft status, and validation", async () => {
  db.rooms = [{ id: 1, name: "Alpha", location: "Floor 1", capacity: 4 }];
  db.schedules.push({
    id: "1",
    event_id: "5",
    created_by: 1,
    status: "published",
    solver_status: "success",
    message: "ok",
    version: 1,
    published_at: "2027-01-02T00:00:00.000Z",
    published_by: 1,
    created_at: "2027-01-01T00:00:00.000Z",
    updated_at: "2027-01-02T00:00:00.000Z",
  });
  db.assignments.push({
    id: "10",
    schedule_id: "1",
    event_id: "5",
    round_id: "screen",
    candidate_id: "21",
    interviewer_id: "31",
    availability_id: "101",
    room_id: "1",
    start_time: "2027-01-04T09:00:00.000Z",
    end_time: "2027-01-04T09:30:00.000Z",
    created_at: "2027-01-01T00:00:00.000Z",
  });

  // Non-coordinator rejected
  const candRes = await request(
    "GET",
    "/api/schedules/1/assignments/10/available-rooms",
    { token: tokenFor(21, "candidate") }
  );
  assert.equal(candRes.status, 403);

  // Other coordinator cannot access
  const otherRes = await request(
    "GET",
    "/api/schedules/1/assignments/10/available-rooms",
    { token: tokenFor(2, "coordinator") }
  );
  assert.equal(otherRes.status, 404);

  // Published schedule cannot be viewed or edited
  const pubAvailRes = await request(
    "GET",
    "/api/schedules/1/assignments/10/available-rooms",
    { token: tokenFor(1, "coordinator") }
  );
  assert.equal(pubAvailRes.status, 409);
  assert.equal((await pubAvailRes.json()).error.code, "SCHEDULE_NOT_EDITABLE");

  const pubPatchRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: null } }
  );
  assert.equal(pubPatchRes.status, 409);
  assert.equal((await pubPatchRes.json()).error.code, "SCHEDULE_NOT_EDITABLE");

  // Invalid IDs & bodies
  const badIdRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/abc/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "1" } }
  );
  assert.equal(badIdRes.status, 400);

  const badBodyRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "1", extra: true } }
  );
  assert.equal(badBodyRes.status, 400);
});

test("PATCH assignment room updates draft room, clears room, and rejects conflicts with rollback", async () => {
  db.rooms = [
    { id: 1, name: "Alpha", location: "Floor 1", capacity: 4 },
    { id: 2, name: "Beta", location: "Floor 2", capacity: 6 },
    { id: 3, name: "Gamma", location: "Floor 3", capacity: 2 },
  ];
  db.schedules.push({
    id: "1",
    event_id: "5",
    created_by: 1,
    status: "draft",
    solver_status: "success",
    message: "ok",
    version: 1,
    published_at: null,
    published_by: null,
    created_at: "2027-01-01T00:00:00.000Z",
    updated_at: "2027-01-01T00:00:00.000Z",
  });
  db.assignments.push(
    {
      id: "10",
      schedule_id: "1",
      event_id: "5",
      round_id: "screen",
      candidate_id: "21",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "1",
      start_time: "2027-01-04T09:00:00.000Z",
      end_time: "2027-01-04T09:30:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    },
    {
      id: "11",
      schedule_id: "1",
      event_id: "5",
      round_id: "tech",
      candidate_id: "22",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "3",
      start_time: "2027-01-04T09:00:00.000Z",
      end_time: "2027-01-04T09:30:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    }
  );

  // Valid update to room 2
  const okRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "2" } }
  );
  const okBody = await okRes.json();
  assert.equal(okRes.status, 200);
  assert.equal(okBody.assignment.roomId, "2");
  assert.equal(okBody.assignment.roomName, "Beta");
  assert.equal(db.assignments[0].room_id, "2");

  // Conflicting draft assignment room 3 rejected and rolled back
  const conflictRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "3" } }
  );
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).error.code, "ROOM_CONFLICT");
  assert.equal(db.assignments[0].room_id, "2");

  // Unknown room 999 returns 404 ROOM_NOT_FOUND
  const missingRoomRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "999" } }
  );
  assert.equal(missingRoomRes.status, 404);
  assert.equal((await missingRoomRes.json()).error.code, "ROOM_NOT_FOUND");
  assert.equal(db.assignments[0].room_id, "2");

  // DB 23P01 constraint mapped to 409 ROOM_CONFLICT
  injectFailure = {
    match: (sql) => sql.startsWith("UPDATE schedule_assignments SET room_id = $1"),
    error: Object.assign(new Error("gist room overlap"), {
      code: "23P01",
      constraint: "schedule_assignments_room_no_overlap",
    }),
  };
  const gistRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: "1" } }
  );
  assert.equal(gistRes.status, 409);
  assert.equal((await gistRes.json()).error.code, "ROOM_CONFLICT");
  assert.equal(db.assignments[0].room_id, "2");

  // Clearing room (roomId: null) succeeds
  const clearRes = await request(
    "PATCH",
    "/api/schedules/1/assignments/10/room",
    { token: tokenFor(1, "coordinator"), body: { roomId: null } }
  );
  const clearBody = await clearRes.json();
  assert.equal(clearRes.status, 200);
  assert.equal(clearBody.assignment.roomId, null);
  assert.equal(clearBody.assignment.roomName, null);
  assert.equal(db.assignments[0].room_id, null);
});

test("draft, schedule history detail, and room update return interviewerName and handle missing user gracefully", async () => {
  db.users = [
    { id: 31, name: "Jordan Lee" },
    { id: 32, name: "Taylor Morgan" },
  ];
  db.rooms = [
    { id: 1, name: "Alpha", location: "Floor 1", capacity: 4 },
    { id: 2, name: "Beta", location: "Floor 2", capacity: 6 },
  ];
  db.schedules.push(
    {
      id: "1",
      event_id: "5",
      created_by: 1,
      status: "published",
      solver_status: "success",
      message: "published v1",
      version: 1,
      published_at: "2027-01-01T01:00:00.000Z",
      published_by: 1,
      created_at: "2027-01-01T00:00:00.000Z",
      updated_at: "2027-01-01T01:00:00.000Z",
    },
    {
      id: "2",
      event_id: "5",
      created_by: 1,
      status: "draft",
      solver_status: "success",
      message: "draft v2",
      version: 2,
      published_at: null,
      published_by: null,
      created_at: "2027-01-02T00:00:00.000Z",
      updated_at: "2027-01-02T00:00:00.000Z",
    }
  );
  db.assignments.push(
    {
      id: "10",
      schedule_id: "1",
      event_id: "5",
      round_id: "screen",
      candidate_id: "21",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "1",
      start_time: "2027-01-04T09:00:00.000Z",
      end_time: "2027-01-04T09:30:00.000Z",
      created_at: "2027-01-01T00:00:00.000Z",
    },
    {
      id: "11",
      schedule_id: "2",
      event_id: "5",
      round_id: "screen",
      candidate_id: "21",
      interviewer_id: "31",
      availability_id: "101",
      room_id: "1",
      start_time: "2027-01-04T09:00:00.000Z",
      end_time: "2027-01-04T09:30:00.000Z",
      created_at: "2027-01-02T00:00:00.000Z",
    },
    {
      id: "12",
      schedule_id: "2",
      event_id: "5",
      round_id: "system",
      candidate_id: "22",
      interviewer_id: "32",
      availability_id: "102",
      room_id: null,
      start_time: "2027-01-04T09:30:00.000Z",
      end_time: "2027-01-04T10:00:00.000Z",
      created_at: "2027-01-02T00:00:00.000Z",
    },
    {
      id: "13",
      schedule_id: "2",
      event_id: "5",
      round_id: "final",
      candidate_id: "23",
      interviewer_id: "999",
      availability_id: "103",
      room_id: null,
      start_time: "2027-01-04T10:00:00.000Z",
      end_time: "2027-01-04T10:30:00.000Z",
      created_at: "2027-01-02T00:00:00.000Z",
    }
  );

  // 1. Open latest draft
  const draftRes = await request("GET", "/api/events/5/schedules/latest", {
    token: tokenFor(1, "coordinator"),
  });
  const draftBody = await draftRes.json();
  assert.equal(draftRes.status, 200);
  assert.deepEqual(
    draftBody.schedule.assignments.map((a) => ({
      interviewerId: a.interviewerId,
      interviewerName: a.interviewerName,
    })),
    [
      { interviewerId: "31", interviewerName: "Jordan Lee" },
      { interviewerId: "32", interviewerName: "Taylor Morgan" },
      { interviewerId: "999", interviewerName: null },
    ]
  );

  // 2. Schedule history + open historical schedule by ID
  const historyRes = await request("GET", "/api/events/5/schedules", {
    token: tokenFor(1, "coordinator"),
  });
  assert.equal(historyRes.status, 200);
  const histDetailRes = await request("GET", "/api/schedules/1", {
    token: tokenFor(1, "coordinator"),
  });
  const histDetailBody = await histDetailRes.json();
  assert.equal(histDetailRes.status, 200);
  assert.equal(histDetailBody.schedule.assignments[0].interviewerId, "31");
  assert.equal(histDetailBody.schedule.assignments[0].interviewerName, "Jordan Lee");

  // 3. Change room preserves interviewerId and includes interviewerName
  const patchRes = await request("PATCH", "/api/schedules/2/assignments/11/room", {
    token: tokenFor(1, "coordinator"),
    body: { roomId: "2" },
  });
  const patchBody = await patchRes.json();
  assert.equal(patchRes.status, 200);
  assert.equal(patchBody.assignment.roomId, "2");
  assert.equal(patchBody.assignment.roomName, "Beta");
  assert.equal(patchBody.assignment.interviewerId, "31");
  assert.equal(patchBody.assignment.interviewerName, "Jordan Lee");
});
