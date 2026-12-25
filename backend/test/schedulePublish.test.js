const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const scheduleRoutes = require("../src/routes/scheduleRoutes");
const {
  CANDIDATE_LOCK_NAMESPACE,
  INTERVIEWER_LOCK_NAMESPACE,
} = require("../src/controllers/bookingController");
const { parseTimestampMicros } = require("../src/utils/intervals");

const previousJwtSecret = process.env.JWT_SECRET;
const originalQuery = pool.query;
const originalConnect = pool.connect;
const originalFetch = global.fetch;
const testJwtSecret = "schedule-publish-tests-only-secret";

let server;
let baseUrl;
let db;
let queryLog;
let releaseCalls;
let lockChains;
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

const acquireMutex = async (key) => {
  const prev = lockChains.get(key) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  lockChains.set(key, prev.then(() => next));
  await prev;
  return () => {
    release();
    if (lockChains.get(key) === next) {
      lockChains.delete(key);
    }
  };
};

const resetDb = () => {
  queryLog = [];
  releaseCalls = [];
  lockChains = new Map();
  injectFailure = null;
  db = {
    dbNow: "2027-01-04 08:00:00+00",
    events: [
      {
        id: "5",
        coordinator_id: 1,
        time_zone: "UTC",
        start_date: "2027-01-04",
        end_date: "2027-01-04",
        candidate_buffer_minutes: 0,
        interviewer_buffer_minutes: 0,
        is_active: true,
        range_start_exact: "2027-01-04 00:00:00+00",
        range_end_exact: "2027-01-05 00:00:00+00",
      },
      {
        id: "6",
        coordinator_id: 2,
        time_zone: "UTC",
        start_date: "2027-01-04",
        end_date: "2027-01-04",
        candidate_buffer_minutes: 0,
        interviewer_buffer_minutes: 0,
        is_active: true,
        range_start_exact: "2027-01-04 00:00:00+00",
        range_end_exact: "2027-01-05 00:00:00+00",
      },
    ],
    schedules: [
      {
        id: "1",
        event_id: "5",
        created_by: 1,
        status: "draft",
        solver_status: "success",
        message: "All required interviews were scheduled.",
        version: 1,
        published_at: null,
        published_by: null,
        created_at: "2027-01-03T10:00:00.000Z",
        updated_at: "2027-01-03T10:00:00.000Z",
      },
    ],
    assignments: [
      {
        id: "10",
        schedule_id: "1",
        event_id: "5",
        round_id: "screen",
        candidate_id: 21,
        interviewer_id: 31,
        availability_id: "101",
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T09:30:00Z"),
        start_time_exact: "2027-01-04 09:00:00+00",
        end_time_exact: "2027-01-04 09:30:00+00",
      },
    ],
    unscheduled: [],
    workingHours: [
      { event_id: "5", day_of_week: "MONDAY", start_time: "09:00:00", end_time: "12:00:00" },
    ],
    rounds: [
      {
        event_id: "5",
        round_id: "screen",
        round_order: 1,
        duration_minutes: 30,
        required_skills: ["JavaScript"],
      },
    ],
    enrollments: [{ event_id: "5", candidate_id: 21 }],
    candidateAvailability: [
      {
        event_id: "5",
        candidate_id: 21,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
        start_time_exact: "2027-01-04 09:00:00+00",
        end_time_exact: "2027-01-04 12:00:00+00",
      },
    ],
    interviewerAvailability: [
      {
        id: "101",
        interviewer_id: 31,
        start_time: new Date("2027-01-04T09:00:00Z"),
        end_time: new Date("2027-01-04T12:00:00Z"),
        start_time_exact: "2027-01-04 09:00:00+00",
        end_time_exact: "2027-01-04 12:00:00+00",
      },
    ],
    users: [{ id: 31, role: "interviewer", skill_tags: ["JavaScript"] }],
    rooms: [],
    bookings: [],
    holds: [],
    notifications: [],
    nextBookingId: 1,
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
  resetDb();

  pool.query = async (sql, values = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    queryLog.push({ sql: normalized, values });

    if (normalized.includes("FROM schedules s JOIN events e ON e.id = s.event_id") && normalized.startsWith("SELECT s.status")) {
      const found = db.schedules.find((s) => {
        const ev = db.events.find((e) => String(e.id) === String(s.event_id));
        return String(s.id) === String(values[0]) && ev && Number(ev.coordinator_id) === Number(values[1]);
      });
      return { rows: found ? [{ status: found.status }] : [] };
    }
    if (normalized.includes("FROM schedules s JOIN events e ON e.id = s.event_id")) {
      const found = db.schedules.find((s) => {
        const ev = db.events.find((e) => String(e.id) === String(s.event_id));
        return String(s.id) === String(values[0]) && ev && Number(ev.coordinator_id) === Number(values[1]);
      });
      return { rows: found ? [found] : [] };
    }
    if (normalized.includes("FROM schedule_assignments")) {
      return { rows: db.assignments.filter((a) => String(a.schedule_id) === String(values[0])) };
    }
    if (normalized.includes("FROM schedule_unscheduled")) {
      return { rows: db.unscheduled.filter((u) => String(u.schedule_id) === String(values[0])) };
    }
    if (normalized.startsWith("UPDATE schedules s SET status = 'discarded'")) {
      const release = await acquireMutex(`schedule:${values[0]}`);
      try {
        const found = db.schedules.find((s) => {
          const ev = db.events.find((e) => String(e.id) === String(s.event_id));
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
        return { rows: [{ ...found }] };
      } finally {
        release();
      }
    }
    throw new Error(`Unexpected pool.query: ${normalized}`);
  };

  pool.connect = async () => {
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

        if (injectFailure && injectFailure.match(normalized, values)) {
          const err = injectFailure.error;
          if (injectFailure.once !== false) {
            injectFailure = null;
          }
          throw err;
        }

        if (normalized === "BEGIN") {
          txSnapshot = {
            schedules: db.schedules.map((r) => ({ ...r })),
            bookings: db.bookings.map((r) => ({ ...r })),
            notifications: db.notifications.map((r) => ({ ...r })),
            nextBookingId: db.nextBookingId,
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
            db.bookings = txSnapshot.bookings;
            db.notifications = txSnapshot.notifications;
            db.nextBookingId = txSnapshot.nextBookingId;
            txSnapshot = null;
          }
          releaseLocks();
          return { rows: [] };
        }
        if (normalized.startsWith("SELECT s.id, s.event_id FROM schedules s JOIN events e ON e.id = s.event_id")) {
          const found = db.schedules.find((s) => {
            const ev = db.events.find((e) => String(e.id) === String(s.event_id));
            return String(s.id) === String(values[0]) && ev && Number(ev.coordinator_id) === Number(values[1]);
          });
          return { rows: found ? [{ id: found.id, event_id: found.event_id }] : [] };
        }
        if (normalized.includes("FROM events") && normalized.includes("FOR NO KEY UPDATE")) {
          const release = await acquireMutex(`event:${values[0]}`);
          heldReleases.push(release);
          const rows = db.events.filter(
            (e) => String(e.id) === String(values[0]) && Number(e.coordinator_id) === Number(values[1])
          );
          return { rows: rows.map((e) => ({ ...e })) };
        }
        if (normalized.includes("FROM schedules") && normalized.includes("FOR UPDATE")) {
          const release = await acquireMutex(`schedule:${values[0]}`);
          heldReleases.push(release);
          const found = db.schedules.find((s) => String(s.id) === String(values[0]));
          return { rows: found ? [{ ...found }] : [] };
        }
        if (normalized.includes("FROM schedule_assignments")) {
          const rows = db.assignments
            .filter((a) => String(a.schedule_id) === String(values[0]))
            .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
          return { rows: rows.map((r) => ({ ...r })) };
        }
        if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
          const release = await acquireMutex(`adv:${values[0]}:${values[1]}`);
          heldReleases.push(release);
          return { rows: [] };
        }
        if (normalized.includes("FROM interviewer_availability") && normalized.includes("FOR UPDATE")) {
          const reqStartUs = parseTimestampMicros(values[1]);
          const reqEndUs = parseTimestampMicros(values[2]);
          const matches = db.interviewerAvailability.filter((row) => {
            const startUs = parseTimestampMicros(row.start_time_exact ?? row.start_time);
            const endUs = parseTimestampMicros(row.end_time_exact ?? row.end_time);
            return (
              String(row.interviewer_id) === String(values[0]) &&
              startUs <= reqStartUs &&
              endUs >= reqEndUs
            );
          });
          return { rows: matches.map((r) => ({ ...r })) };
        }
        if (normalized.includes("FROM rooms") && normalized.includes("FOR UPDATE")) {
          const requestedIds = new Set((values[0] || []).map(String));
          const matched = (db.rooms || [])
            .filter((r) => requestedIds.has(String(r.id)))
            .sort((a, b) => Number(a.id) - Number(b.id));
          for (const room of matched) {
            const release = await acquireMutex(`room:${room.id}`);
            heldReleases.push(release);
          }
          return { rows: matched.map((r) => ({ id: r.id, name: r.name })) };
        }
        if (normalized === "SELECT clock_timestamp()::text AS db_now_exact") {
          return { rows: [{ db_now_exact: db.dbNow }] };
        }
        if (normalized.includes("FROM event_working_hours")) {
          return { rows: db.workingHours.filter((w) => String(w.event_id) === String(values[0])) };
        }
        if (normalized.includes("FROM event_rounds")) {
          return { rows: db.rounds.filter((r) => String(r.event_id) === String(values[0])) };
        }
        if (normalized.includes("FROM event_candidates")) {
          const ids = new Set(values[1].map(String));
          return {
            rows: db.enrollments.filter(
              (ec) => String(ec.event_id) === String(values[0]) && ids.has(String(ec.candidate_id))
            ),
          };
        }
        if (normalized.includes("FROM event_candidate_availability")) {
          const ids = new Set(values[1].map(String));
          return {
            rows: db.candidateAvailability.filter(
              (a) => String(a.event_id) === String(values[0]) && ids.has(String(a.candidate_id))
            ),
          };
        }
        if (normalized.includes("FROM users")) {
          const ids = new Set(values[0].map(String));
          return { rows: db.users.filter((u) => ids.has(String(u.id))) };
        }
        if (normalized.includes("FROM interview_bookings") && normalized.includes("end_time >")) {
          const cIds = new Set(values[0].map(String));
          const iIds = new Set(values[1].map(String));
          const rIds = new Set((values[5] || []).map(String));
          const bufferUs = BigInt(values[4]) * 60_000_000n;
          const minStartUs = parseTimestampMicros(values[2]) - bufferUs;
          const maxEndUs = parseTimestampMicros(values[3]) + bufferUs;
          return {
            rows: db.bookings.filter((b) => {
              const bStartUs = parseTimestampMicros(b.start_time_exact ?? b.start_time);
              const bEndUs = parseTimestampMicros(b.end_time_exact ?? b.end_time);
              return (
                b.status === "confirmed" &&
                (cIds.has(String(b.candidate_id)) ||
                  iIds.has(String(b.interviewer_id)) ||
                  (b.room_id !== undefined && b.room_id !== null && rIds.has(String(b.room_id)))) &&
                bEndUs > minStartUs &&
                bStartUs < maxEndUs
              );
            }),
          };
        }
        if (normalized.includes("FROM availability_holds")) {
          const cIds = new Set(values[0].map(String));
          const iIds = new Set(values[1].map(String));
          const rIds = new Set((values[5] || []).map(String));
          const bufferUs = BigInt(values[4]) * 60_000_000n;
          const minStartUs = parseTimestampMicros(values[2]) - bufferUs;
          const maxEndUs = parseTimestampMicros(values[3]) + bufferUs;
          const nowUs = parseTimestampMicros(db.dbNow);
          return {
            rows: db.holds.filter((h) => {
              const hStartUs = parseTimestampMicros(h.start_time_exact ?? h.start_time);
              const hEndUs = parseTimestampMicros(h.end_time_exact ?? h.end_time);
              const expUs = h.expires_at_exact
                ? parseTimestampMicros(h.expires_at_exact)
                : nowUs + 1n;
              return (
                expUs > nowUs &&
                (cIds.has(String(h.candidate_id)) ||
                  iIds.has(String(h.interviewer_id)) ||
                  (h.room_id !== undefined && h.room_id !== null && rIds.has(String(h.room_id)))) &&
                hEndUs > minStartUs &&
                hStartUs < maxEndUs
              );
            }),
          };
        }
        if (normalized.includes("SELECT candidate_id, round_id FROM interview_bookings")) {
          const cIds = new Set(values[1].map(String));
          return {
            rows: db.bookings
              .filter(
                (b) =>
                  String(b.event_id) === String(values[0]) &&
                  b.status === "confirmed" &&
                  cIds.has(String(b.candidate_id))
              )
              .map((b) => ({ candidate_id: b.candidate_id, round_id: b.round_id })),
          };
        }
        if (normalized.startsWith("INSERT INTO interview_bookings")) {
          const row = {
            id: String(db.nextBookingId++),
            availability_id: String(values[0]),
            interviewer_id: Number(values[1]),
            candidate_id: Number(values[2]),
            start_time: values[3],
            end_time: values[4],
            start_time_exact: values[3],
            end_time_exact: values[4],
            event_id: String(values[5]),
            round_id: values[6],
            room_id: values[7] === null || values[7] === undefined ? null : String(values[7]),
            status: "confirmed",
            cancelled_at: null,
            source_schedule_id: String(values[8]),
            created_at: new Date().toISOString(),
          };
          db.bookings.push(row);
          return { rows: [{ ...row }] };
        }
        if (normalized.startsWith("INSERT INTO notifications")) {
          const row = {
            user_id: Number(values[0]),
            type: values[1],
            title: values[2],
            message: values[3],
            event_id: values[4] === null || values[4] === undefined ? null : String(values[4]),
          };
          db.notifications.push(row);
          return { rows: [{ ...row }] };
        }
        if (normalized.startsWith("UPDATE schedules SET status = 'published'")) {
          const found = db.schedules.find(
            (s) =>
              String(s.id) === String(values[0]) &&
              String(s.event_id) === String(values[2]) &&
              s.status === "draft"
          );
          if (!found) {
            return { rows: [] };
          }
          found.status = "published";
          found.published_by = Number(values[1]);
          found.published_at = db.dbNow;
          found.updated_at = db.dbNow;
          return { rows: [{ ...found }] };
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

test("publishes draft atomically with global lock ordering and source_schedule_id", async () => {
  // Add a second assignment with higher IDs out of order to verify lock sorting.
  db.rounds.push({
    event_id: "5",
    round_id: "panel",
    round_order: 2,
    duration_minutes: 30,
    required_skills: ["JavaScript"],
  });
  db.enrollments.push({ event_id: "5", candidate_id: 22 });
  db.candidateAvailability.push({
    event_id: "5",
    candidate_id: 22,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.users.push({ id: 32, role: "interviewer", skill_tags: ["javascript"] });
  db.interviewerAvailability.push({
    id: "102",
    interviewer_id: 32,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.assignments.unshift({
    id: "11",
    schedule_id: "1",
    event_id: "5",
    round_id: "panel",
    candidate_id: 22,
    interviewer_id: 32,
    availability_id: "102",
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T09:30:00Z"),
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 09:30:00+00",
  });

  const res = await request("POST", "/api/schedules/1/publish", {
    token: tokenFor(1),
  });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.schedule.status, "published");
  assert.equal(body.schedule.publishedBy, 1);
  assert.ok(body.schedule.publishedAt);
  assert.equal(body.bookings.length, 2);
  assert.ok(body.bookings.every((b) => b.sourceScheduleId === "1" && b.status === "confirmed" && b.eventId === "5"));
  assert.deepEqual(releaseCalls, [undefined]);

  const txSql = queryLog.filter((q) => q.tx);
  const idx = (pred) => txSql.findIndex(pred);
  const eventLockIdx = idx((q) => q.sql.includes("FROM events") && q.sql.includes("FOR NO KEY UPDATE"));
  const schedLockIdx = idx((q) => q.sql.includes("FROM schedules") && q.sql.includes("FOR UPDATE"));
  const hoursLockIdx = idx((q) => q.sql.includes("FROM event_working_hours") && q.sql.includes("FOR SHARE"));
  const roundsLockIdx = idx((q) => q.sql.includes("FROM event_rounds") && q.sql.includes("FOR SHARE"));
  const bookingsQuery = txSql.find((q) => q.sql.includes("FROM interview_bookings") && q.sql.includes("end_time >"));
  const holdsQuery = txSql.find((q) => q.sql.includes("FROM availability_holds"));
  const advLocks = txSql
    .filter((q) => q.sql.startsWith("SELECT pg_advisory_xact_lock"))
    .map((q) => [q.values[0], q.values[1]]);
  assert.ok(eventLockIdx < schedLockIdx);
  assert.ok(hoursLockIdx > schedLockIdx);
  assert.ok(roundsLockIdx > schedLockIdx);
  assert.ok(bookingsQuery && bookingsQuery.sql.includes("status = 'confirmed'"));
  assert.ok(bookingsQuery.sql.includes("INTERVAL '1 minute'"));
  assert.ok(holdsQuery && holdsQuery.sql.includes("expires_at > clock_timestamp()"));
  assert.ok(holdsQuery.sql.includes("INTERVAL '1 minute'"));
  assert.deepEqual(advLocks, [
    [CANDIDATE_LOCK_NAMESPACE, "21"],
    [CANDIDATE_LOCK_NAMESPACE, "22"],
    [INTERVIEWER_LOCK_NAMESPACE, "31"],
    [INTERVIEWER_LOCK_NAMESPACE, "32"],
  ]);

  // Published schedule cannot be discarded or retrieved-broken.
  const delRes = await request("DELETE", "/api/schedules/1", { token: tokenFor(1) });
  assert.equal(delRes.status, 409);
  const getRes = await request("GET", "/api/schedules/1", { token: tokenFor(1) });
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).schedule.status, "published");
});

test("rejects empty, already-published, discarded, superseded, inactive, unknown, and unauthorized publishes", async () => {
  // Empty schedule
  db.assignments = [];
  let res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "SCHEDULE_EMPTY");

  // Restore assignment for status checks.
  resetDb();
  db.schedules[0].status = "published";
  db.schedules[0].published_at = "2027-01-03T12:00:00Z";
  db.schedules[0].published_by = 1;
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "SCHEDULE_ALREADY_PUBLISHED");
  assert.equal(db.bookings.length, 0);

  db.schedules[0].status = "discarded";
  db.schedules[0].published_at = null;
  db.schedules[0].published_by = null;
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "SCHEDULE_NOT_PUBLISHABLE");

  db.schedules[0].status = "superseded";
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "SCHEDULE_NOT_PUBLISHABLE");

  // Inactive event
  db.schedules[0].status = "draft";
  db.events[0].is_active = false;
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "EVENT_INACTIVE");

  // Unknown, other coordinator, invalid scheduleId, invalid coordinatorId, non-coordinator, non-empty body
  db.events[0].is_active = true;
  assert.equal((await request("POST", "/api/schedules/999/publish", { token: tokenFor(1) })).status, 404);
  assert.equal((await request("POST", "/api/schedules/1/publish", { token: tokenFor(2) })).status, 404);
  assert.equal((await request("POST", "/api/schedules/abc/publish", { token: tokenFor(1) })).status, 400);
  assert.equal((await request("POST", "/api/schedules/1/publish", { token: tokenFor("bad") })).status, 401);
  assert.equal((await request("POST", "/api/schedules/1/publish", { token: tokenFor(21, "candidate") })).status, 403);
  assert.equal((await request("POST", "/api/schedules/1/publish", { token: tokenFor(1), body: { force: true } })).status, 400);
});

test("revalidation rejects stale drafts with structured conflicts and zero bookings", async () => {
  const cases = [
    ["PAST_ASSIGNMENT", () => { db.dbNow = "2027-01-04 09:00:00+00"; }],
    ["OUTSIDE_WORKING_HOURS", () => { db.workingHours[0].start_time = "10:00:00"; }],
    ["OUTSIDE_EVENT_RANGE", () => {
      db.events[0].range_start_exact = "2027-01-04 10:00:00+00";
    }],
    ["CANDIDATE_NOT_ENROLLED", () => { db.enrollments = []; }],
    ["CANDIDATE_UNAVAILABLE", () => { db.candidateAvailability = []; }],
    ["ROUND_NOT_FOUND", () => { db.rounds = []; }],
    ["DURATION_MISMATCH", () => { db.rounds[0].duration_minutes = 45; }],
    ["INTERVIEWER_INVALID", () => { db.users[0].role = "candidate"; }],
    ["MISSING_REQUIRED_SKILLS", () => { db.users[0].skill_tags = ["Python"]; }],
    ["INTERVIEWER_UNAVAILABLE", () => { db.interviewerAvailability = []; }],
    ["AVAILABILITY_AMBIGUOUS", () => {
      db.interviewerAvailability.push({
        id: "102",
        interviewer_id: 31,
        start_time_exact: "2027-01-04 09:00:00+00",
        end_time_exact: "2027-01-04 12:00:00+00",
      });
    }],
    ["AVAILABILITY_CHANGED", () => { db.interviewerAvailability[0].id = "999"; }],
    ["CANDIDATE_UNAVAILABLE", () => {
      // Microsecond mismatch: candidate window starts 0.8ms after assignment start.
      db.candidateAvailability[0].start_time_exact = "2027-01-04 09:00:00.000800+00";
    }],
    ["DUPLICATE_ROUND_BOOKING", () => {
      db.bookings.push({
        id: "99",
        event_id: "5",
        round_id: "screen",
        candidate_id: 21,
        interviewer_id: 99,
        start_time_exact: "2027-01-04 11:00:00+00",
        end_time_exact: "2027-01-04 11:30:00+00",
        status: "confirmed",
      });
    }],
    ["CANDIDATE_BOOKING_CONFLICT", () => {
      db.events[0].candidate_buffer_minutes = 15;
      db.bookings.push({
        id: "98",
        event_id: "7",
        round_id: "other",
        candidate_id: 21,
        interviewer_id: 88,
        start_time_exact: "2027-01-04 09:30:00+00",
        end_time_exact: "2027-01-04 10:00:00+00",
        status: "confirmed",
      });
    }],
    ["INTERVIEWER_BOOKING_CONFLICT", () => {
      db.events[0].interviewer_buffer_minutes = 10;
      db.bookings.push({
        id: "97",
        event_id: "7",
        round_id: "other",
        candidate_id: 88,
        interviewer_id: 31,
        start_time_exact: "2027-01-04 09:35:00+00",
        end_time_exact: "2027-01-04 10:05:00+00",
        status: "confirmed",
      });
    }],
    ["CANDIDATE_HOLD_CONFLICT", () => {
      db.holds.push({
        id: "76",
        candidate_id: 21,
        interviewer_id: 88,
        start_time_exact: "2027-01-04 09:10:00+00",
        end_time_exact: "2027-01-04 09:40:00+00",
        expires_at_exact: "2027-01-04 08:05:00+00",
      });
    }],
    ["INTERVIEWER_HOLD_CONFLICT", () => {
      db.holds.push({
        id: "77",
        candidate_id: 99,
        interviewer_id: 31,
        start_time_exact: "2027-01-04 09:15:00+00",
        end_time_exact: "2027-01-04 09:45:00+00",
        expires_at_exact: "2027-01-04 08:05:00+00",
      });
    }],
  ];

  for (const [expectedCode, mutate] of cases) {
    resetDb();
    mutate();
    const initialBookingsCount = db.bookings.length;
    const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
    const body = await res.json();
    assert.equal(res.status, 409, `expected 409 for ${expectedCode}`);
    assert.equal(body.error.code, "PUBLISH_CONFLICT");
    assert.ok(
      body.error.conflicts.some((c) => c.code === expectedCode),
      `expected conflict ${expectedCode}, got ${JSON.stringify(body.error.conflicts)}`
    );
    assert.equal(db.bookings.length, initialBookingsCount);
    assert.equal(db.schedules[0].status, "draft");
    assert.equal(db.schedules[0].published_at, null);
    assert.equal(db.schedules[0].published_by, null);
    assert.deepEqual(releaseCalls, [undefined]);
  }
});

test("intra-schedule round ordering and buffer violations are rejected atomically", async () => {
  db.events[0].candidate_buffer_minutes = 15;
  db.rounds.push({
    event_id: "5",
    round_id: "panel",
    round_order: 2,
    duration_minutes: 30,
    required_skills: ["JavaScript"],
  });
  db.users.push({ id: 32, role: "interviewer", skill_tags: ["JavaScript"] });
  db.interviewerAvailability.push({
    id: "102",
    interviewer_id: 32,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.assignments.push({
    id: "11",
    schedule_id: "1",
    event_id: "5",
    round_id: "panel",
    candidate_id: 21,
    interviewer_id: 32,
    availability_id: "102",
    start_time: new Date("2027-01-04T09:30:00Z"),
    end_time: new Date("2027-01-04T10:00:00Z"),
    start_time_exact: "2027-01-04 09:30:00+00",
    end_time_exact: "2027-01-04 10:00:00+00",
  });

  const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "CANDIDATE_ORDER_OR_BUFFER_CONFLICT"));
  assert.equal(db.bookings.length, 0);
  assert.equal(db.schedules[0].status, "draft");
});

test("partial booking insert failure rolls back everything and preserves draft status", async () => {
  db.rounds.push({
    event_id: "5",
    round_id: "panel",
    round_order: 2,
    duration_minutes: 30,
    required_skills: ["JavaScript"],
  });
  db.assignments.push({
    id: "11",
    schedule_id: "1",
    event_id: "5",
    round_id: "panel",
    candidate_id: 21,
    interviewer_id: 31,
    availability_id: "101",
    start_time: new Date("2027-01-04T10:00:00Z"),
    end_time: new Date("2027-01-04T10:30:00Z"),
    start_time_exact: "2027-01-04 10:00:00+00",
    end_time_exact: "2027-01-04 10:30:00+00",
  });

  let insertCount = 0;
  injectFailure = {
    match: (sql) => {
      if (sql.startsWith("INSERT INTO interview_bookings")) {
        insertCount += 1;
        return insertCount === 2;
      }
      return false;
    },
    error: Object.assign(new Error("overlap on second insert"), { code: "23P01" }),
  };

  const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "PUBLISH_CONFLICT");
  assert.equal(db.bookings.length, 0);
  assert.equal(db.schedules[0].status, "draft");
  assert.deepEqual(releaseCalls, [undefined]);
});

test("concurrent publish requests publish once and reject the second attempt without duplicate bookings", async () => {
  const [p1, p2] = await Promise.all([
    request("POST", "/api/schedules/1/publish", { token: tokenFor(1) }),
    request("POST", "/api/schedules/1/publish", { token: tokenFor(1) }),
  ]);
  const statuses = [p1.status, p2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  assert.equal(db.schedules[0].status, "published");
  assert.equal(db.bookings.length, 1);
});

test("broken rollback passes rollback error to client.release without masking original failure", async () => {
  const rollbackErr = Object.assign(new Error("socket died"), { code: "08006" });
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
      match: (sql) => sql.startsWith("INSERT INTO interview_bookings"),
      error: Object.assign(new Error("db failure"), { code: "XX000" }),
    };
    const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
    assert.equal(res.status, 500);
    assert.equal(releaseCalls.length, 1);
    assert.equal(releaseCalls[0], rollbackErr);
  } finally {
    pool.connect = prevConnect;
  }
});

test("database 23505 and 23514 failures map to clean 409 responses", async () => {
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO interview_bookings"),
    error: Object.assign(new Error("dup round"), {
      code: "23505",
      constraint: "interview_bookings_event_candidate_round_key",
    }),
  };
  let res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  let body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error.conflicts[0].code, "DUPLICATE_ROUND_BOOKING");

  resetDb();
  injectFailure = {
    match: (sql) => sql.startsWith("UPDATE schedules SET status = 'published'"),
    error: Object.assign(new Error("trigger rejected"), { code: "23514" }),
  };
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error.code, "PUBLISH_CONFLICT");

  // Constraint-specific 23P01 mappings
  resetDb();
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO interview_bookings"),
    error: Object.assign(new Error("interviewer overlap"), {
      code: "23P01",
      constraint: "interview_bookings_interviewer_no_overlap",
    }),
  };
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error.conflicts[0].code, "INTERVIEWER_BOOKING_CONFLICT");

  resetDb();
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO interview_bookings"),
    error: Object.assign(new Error("candidate overlap"), {
      code: "23P01",
      constraint: "interview_bookings_candidate_no_overlap",
    }),
  };
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error.conflicts[0].code, "CANDIDATE_BOOKING_CONFLICT");
});

test("intra-schedule interviewer buffer conflict is rejected atomically", async () => {
  db.events[0].interviewer_buffer_minutes = 15;
  db.enrollments.push({ event_id: "5", candidate_id: 22 });
  db.candidateAvailability.push({
    event_id: "5",
    candidate_id: 22,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.assignments.push({
    id: "11",
    schedule_id: "1",
    event_id: "5",
    round_id: "screen",
    candidate_id: 22,
    interviewer_id: 31,
    availability_id: "101",
    start_time: new Date("2027-01-04T09:30:00Z"),
    end_time: new Date("2027-01-04T10:00:00Z"),
    start_time_exact: "2027-01-04 09:30:00+00",
    end_time_exact: "2027-01-04 10:00:00+00",
  });

  const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "INTERVIEWER_BUFFER_CONFLICT"));
  assert.equal(db.bookings.length, 0);
  assert.equal(db.schedules[0].status, "draft");
  assert.equal(db.schedules[0].published_at, null);
  assert.equal(db.schedules[0].published_by, null);
});

test("null availability_id re-resolves against covering interviewer slot and rejects when absent", async () => {
  db.assignments[0].availability_id = null;
  const okRes = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const okBody = await okRes.json();
  assert.equal(okRes.status, 200);
  assert.equal(okBody.bookings[0].availabilityId, "101");

  resetDb();
  db.assignments[0].availability_id = null;
  db.interviewerAvailability = [];
  const failRes = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const failBody = await failRes.json();
  assert.equal(failRes.status, 409);
  assert.ok(failBody.error.conflicts.some((c) => c.code === "INTERVIEWER_UNAVAILABLE"));
  assert.equal(db.bookings.length, 0);
});

test("expired holds are ignored by the active-hold predicate and duplicate conflict codes are deduplicated", async () => {
  db.holds.push({
    id: "70",
    candidate_id: 21,
    interviewer_id: 31,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 09:30:00+00",
    expires_at_exact: "2027-01-04 07:59:59+00", // expired before dbNow 08:00:00
  });
  const okRes = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(okRes.status, 200);
  assert.equal(db.bookings.length, 1);

  resetDb();
  db.bookings.push(
    {
      id: "81",
      event_id: "7",
      round_id: "other-a",
      candidate_id: 21,
      interviewer_id: 88,
      start_time_exact: "2027-01-04 09:00:00+00",
      end_time_exact: "2027-01-04 09:15:00+00",
      status: "confirmed",
    },
    {
      id: "82",
      event_id: "8",
      round_id: "other-b",
      candidate_id: 21,
      interviewer_id: 89,
      start_time_exact: "2027-01-04 09:15:00+00",
      end_time_exact: "2027-01-04 09:30:00+00",
      status: "confirmed",
    }
  );
  const dupRes = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const dupBody = await dupRes.json();
  assert.equal(dupRes.status, 409);
  assert.equal(
    dupBody.error.conflicts.filter((c) => c.code === "CANDIDATE_BOOKING_CONFLICT").length,
    1
  );
});

test("publish racing with discard allows exactly one transition and keeps state consistent", async () => {
  const [pubRes, delRes] = await Promise.all([
    request("POST", "/api/schedules/1/publish", { token: tokenFor(1) }),
    request("DELETE", "/api/schedules/1", { token: tokenFor(1) }),
  ]);
  assert.deepEqual([pubRes.status, delRes.status].sort(), [200, 409]);

  if (pubRes.status === 200) {
    assert.equal(db.schedules[0].status, "published");
    assert.equal(db.bookings.length, 1);
  } else {
    assert.equal(db.schedules[0].status, "discarded");
    assert.equal(db.bookings.length, 0);
    assert.equal(db.schedules[0].published_at, null);
    assert.equal(db.schedules[0].published_by, null);
  }
});

test("publishes room-assigned draft, locks rooms in ascending order, and creates notifications", async () => {
  db.rooms = [
    { id: 12, name: "Room Beta" },
    { id: 5, name: "Room Alpha" },
  ];
  db.rounds.push({
    event_id: "5",
    round_id: "tech",
    round_order: 2,
    duration_minutes: 30,
    required_skills: ["JavaScript"],
  });
  db.assignments[0].room_id = "12";
  db.assignments.push({
    id: "2",
    schedule_id: "1",
    event_id: "5",
    round_id: "tech",
    candidate_id: 21,
    interviewer_id: 31,
    availability_id: "101",
    room_id: "5",
    start_time: new Date("2027-01-04T09:30:00Z"),
    end_time: new Date("2027-01-04T10:00:00Z"),
    start_time_exact: "2027-01-04 09:30:00+00",
    end_time_exact: "2027-01-04 10:00:00+00",
  });

  const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.bookings.length, 2);
  assert.equal(body.bookings[0].roomId, "12");
  assert.equal(body.bookings[0].roomName, "Room Beta");
  assert.equal(body.bookings[1].roomId, "5");
  assert.equal(body.bookings[1].roomName, "Room Alpha");
  assert.deepEqual(
    db.bookings.map((b) => b.room_id),
    ["12", "5"]
  );

  // Rooms locked in ascending ID order after interviewer_availability locks.
  const roomLockQuery = queryLog.find((q) => q.sql.includes("FROM rooms") && q.sql.includes("FOR UPDATE"));
  assert.ok(roomLockQuery);
  assert.match(roomLockQuery.sql, /ORDER BY id ASC FOR UPDATE/);
  assert.deepEqual(roomLockQuery.values[0], ["5", "12"]);

  const lockOrder = queryLog
    .filter((q) => q.tx)
    .map((q) => q.sql);
  const availIdx = lockOrder.findIndex((s) => s.includes("FROM interviewer_availability"));
  const roomIdx = lockOrder.findIndex((s) => s.includes("FROM rooms"));
  assert.ok(availIdx >= 0 && roomIdx > availIdx);

  // Candidate + interviewer notifications created for each published interview.
  assert.equal(db.notifications.length, 4);
  assert.deepEqual(
    db.notifications.map((n) => ({ user_id: n.user_id, type: n.type, message: n.message })),
    [
      {
        user_id: 21,
        type: "booking_confirmed",
        message: "Your interview (screen) is confirmed in Room Beta.",
      },
      {
        user_id: 31,
        type: "booking_confirmed",
        message: "An interview (screen) was booked with you in Room Beta.",
      },
      {
        user_id: 21,
        type: "booking_confirmed",
        message: "Your interview (tech) is confirmed in Room Alpha.",
      },
      {
        user_id: 31,
        type: "booking_confirmed",
        message: "An interview (tech) was booked with you in Room Alpha.",
      },
    ]
  );
});

test("rejects deleted room, room booking conflict, room hold conflict, and intra-schedule room overlap without creating bookings or notifications", async () => {
  // 1. Deleted/missing room
  db.rooms = [];
  db.assignments[0].room_id = "9";
  let res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  let body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "ROOM_NOT_FOUND"));
  assert.equal(db.bookings.length, 0);
  assert.equal(db.notifications.length, 0);

  // 2. Confirmed booking in the same room (different candidate/interviewer)
  db.rooms = [{ id: 9, name: "Room Alpha" }];
  db.bookings.push({
    id: "70",
    candidate_id: 99,
    interviewer_id: 98,
    room_id: "9",
    event_id: "6",
    round_id: "other",
    status: "confirmed",
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 09:30:00+00",
  });
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "ROOM_BOOKING_CONFLICT"));
  assert.equal(db.bookings.length, 1);
  assert.equal(db.notifications.length, 0);

  // 3. Active hold in the same room (different candidate/interviewer)
  db.bookings = [];
  db.holds.push({
    id: "80",
    candidate_id: 99,
    interviewer_id: 98,
    room_id: "9",
    start_time_exact: "2027-01-04 09:15:00+00",
    end_time_exact: "2027-01-04 09:45:00+00",
  });
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "ROOM_HOLD_CONFLICT"));
  assert.equal(db.bookings.length, 0);
  assert.equal(db.notifications.length, 0);

  // 4. Intra-schedule overlapping room assignments
  db.holds = [];
  db.enrollments.push({ event_id: "5", candidate_id: 22 });
  db.candidateAvailability.push({
    event_id: "5",
    candidate_id: 22,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.users.push({ id: 32, role: "interviewer", skill_tags: ["JavaScript"] });
  db.interviewerAvailability.push({
    id: "102",
    interviewer_id: 32,
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T12:00:00Z"),
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.assignments.push({
    id: "2",
    schedule_id: "1",
    event_id: "5",
    round_id: "screen",
    candidate_id: 22,
    interviewer_id: 32,
    availability_id: "102",
    room_id: "9",
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T09:30:00Z"),
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 09:30:00+00",
  });
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  body = await res.json();
  assert.equal(res.status, 409);
  assert.ok(body.error.conflicts.some((c) => c.code === "ROOM_OVERLAP_CONFLICT"));
  assert.equal(db.bookings.length, 0);
  assert.equal(db.notifications.length, 0);
});

test("maps 23P01 room exclusion violation to 409 and rolls back bookings and notifications on failure", async () => {
  db.rooms = [{ id: 9, name: "Room Alpha" }];
  db.assignments[0].room_id = "9";

  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO interview_bookings"),
    error: Object.assign(new Error("room exclusion"), {
      code: "23P01",
      constraint: "interview_bookings_no_room_overlap",
    }),
  };
  let res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  let body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error.code, "PUBLISH_CONFLICT");
  assert.equal(body.error.conflicts[0].code, "ROOM_BOOKING_CONFLICT");
  assert.equal(db.bookings.length, 0);
  assert.equal(db.notifications.length, 0);
  assert.equal(db.schedules[0].status, "draft");

  // Notification insert failure rolls back inserted bookings and preserves draft status.
  injectFailure = {
    match: (sql) => sql.startsWith("INSERT INTO notifications"),
    error: Object.assign(new Error("notif failure"), { code: "XX000" }),
  };
  res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  assert.equal(res.status, 500);
  assert.equal(db.bookings.length, 0);
  assert.equal(db.notifications.length, 0);
  assert.equal(db.schedules[0].status, "draft");
});

test("publishSchedule includes interviewerName alongside interviewerId for multiple interviewers", async () => {
  db.users = [
    { id: 31, name: "Jordan Lee", role: "interviewer", skill_tags: ["JavaScript"] },
    { id: 32, name: "Taylor Morgan", role: "interviewer", skill_tags: ["JavaScript"] },
  ];
  db.enrollments.push({ event_id: "5", candidate_id: 22 });
  db.candidateAvailability.push({
    event_id: "5",
    candidate_id: 22,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.interviewerAvailability.push({
    id: "102",
    interviewer_id: 32,
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 12:00:00+00",
  });
  db.assignments.push({
    id: "11",
    schedule_id: "1",
    event_id: "5",
    round_id: "screen",
    candidate_id: 22,
    interviewer_id: 32,
    availability_id: "102",
    start_time: new Date("2027-01-04T09:00:00Z"),
    end_time: new Date("2027-01-04T09:30:00Z"),
    start_time_exact: "2027-01-04 09:00:00+00",
    end_time_exact: "2027-01-04 09:30:00+00",
  });

  const res = await request("POST", "/api/schedules/1/publish", { token: tokenFor(1) });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.bookings.length, 2);
  assert.deepEqual(
    body.bookings.map((b) => ({
      interviewerId: String(b.interviewerId),
      interviewerName: b.interviewerName,
    })),
    [
      { interviewerId: "31", interviewerName: "Jordan Lee" },
      { interviewerId: "32", interviewerName: "Taylor Morgan" },
    ]
  );
});
