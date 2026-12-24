const assert = require("node:assert/strict");
const http = require("node:http");
const { after, before, beforeEach, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
const pool = require("../src/config/db");
const availabilityRoutes = require("../src/routes/availabilityRoutes");
const bookingRoutes = require("../src/routes/bookingRoutes");
const eventRoutes = require("../src/routes/eventRoutes");
const {
  CANDIDATE_LOCK_NAMESPACE,
  INTERVIEWER_LOCK_NAMESPACE,
} = require("../src/controllers/bookingController");

const previousJwtSecret = process.env.JWT_SECRET;
const originalConnect = pool.connect;
const originalQuery = pool.query;
const testJwtSecret = "booking-phase2-tests-only-secret";
let server;
let baseUrl;
let state;
let advisoryChain;
let lockEvents;
let failHoldDelete;
let expireHoldOnBookingInsert;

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

const isoPlusHours = (hours) => {
  const date = new Date(Date.now() + hours * 60 * 60 * 1000);
  date.setUTCMinutes(0, 0, 0);
  return date.toISOString();
};

const overlaps = (aStart, aEnd, bStart, bEnd) =>
  Date.parse(aStart) < Date.parse(bEnd) && Date.parse(aEnd) > Date.parse(bStart);

const createFakeClient = () => {
  let heldLocks = [];
  let undoActions = [];
  let released = false;

  const acquireMutex = async (key) => {
    const prev = advisoryChain.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    advisoryChain.set(key, next);
    await prev;
    heldLocks.push(release);
  };

  const releaseAllLocks = () => {
    for (const release of heldLocks.reverse()) {
      release();
    }
    heldLocks = [];
  };

  return {
    async query(sql, params = []) {
      const n = sql.replace(/\s+/g, " ").trim();

      if (n === "BEGIN") {
        undoActions = [];
        return { rows: [], rowCount: 0 };
      }
      if (n === "COMMIT") {
        undoActions = [];
        releaseAllLocks();
        return { rows: [], rowCount: 0 };
      }
      if (n === "ROLLBACK") {
        for (const undo of undoActions.reverse()) {
          undo();
        }
        undoActions = [];
        releaseAllLocks();
        return { rows: [], rowCount: 0 };
      }

      if (n.includes("pg_advisory_xact_lock")) {
        const [ns, id] = params;
        lockEvents.push({ ns, id: String(id) });
        await acquireMutex(`${ns}:${id}`);
        return { rows: [], rowCount: 0 };
      }

      if (n.startsWith("SELECT id, interviewer_id FROM interviewer_availability") && !n.includes("FOR UPDATE")) {
        const slot = state.slots.get(String(params[0]));
        return {
          rows: slot ? [{ id: slot.id, interviewer_id: slot.interviewerId }] : [],
        };
      }

      if (n.includes("FROM interviewer_availability") && n.includes("FOR UPDATE")) {
        const [id, ownerId] = params;
        await acquireMutex(`avail:${id}`);
        const slot = state.slots.get(String(id));
        if (!slot) {
          return { rows: [] };
        }
        if (n.includes("interviewer_id = $2") && String(slot.interviewerId) !== String(ownerId)) {
          return { rows: [] };
        }
        if (n.includes("start_time > clock_timestamp()") && Date.parse(slot.startTime) <= Date.now()) {
          return { rows: [] };
        }
        return {
          rows: [
            {
              id: slot.id,
              interviewer_id: slot.interviewerId,
              start_time: slot.startTime,
              end_time: slot.endTime,
              db_now: new Date().toISOString(),
            },
          ],
        };
      }

      if (n.includes("FROM events e JOIN event_candidates ec")) {
        const key = `${params[0]}:${params[1]}`;
        const ev = state.events.get(String(params[0]));
        const ok = state.enrollments.has(key) && ev?.isActive;
        return {
          rows: ok
            ? [
                {
                  id: String(params[0]),
                  time_zone: ev.timeZone || "UTC",
                  start_date: ev.startDate,
                  end_date: ev.endDate,
                },
              ]
            : [],
        };
      }

      if (n.includes("FROM event_working_hours")) {
        return { rows: state.workingHours.get(String(params[0])) || [] };
      }

      if (n.includes("FROM event_rounds")) {
        const round = state.rounds.get(`${params[0]}:${params[1]}`);
        return {
          rows: round
            ? [
                {
                  duration_minutes: round.durationMinutes,
                  required_skills: round.requiredSkills || [],
                },
              ]
            : [],
        };
      }

      if (n.startsWith("SELECT skill_tags FROM users WHERE id = $1")) {
        const skills = state.interviewerSkills.get(String(params[0])) || [];
        return { rows: [{ skill_tags: skills }] };
      }

      if (n.startsWith("DELETE FROM availability_holds WHERE expires_at <= clock_timestamp()")) {
        const [intId, candId, s, e] = params;
        for (const [hid, hold] of [...state.holds.entries()]) {
          if (
            Date.parse(hold.expiresAt) <= Date.now() &&
            (String(hold.interviewerId) === String(intId) ||
              String(hold.candidateId) === String(candId)) &&
            overlaps(hold.startTime, hold.endTime, s, e)
          ) {
            state.holds.delete(hid);
            undoActions.push(() => state.holds.set(hid, hold));
          }
        }
        return { rows: [], rowCount: 0 };
      }

      if (n.startsWith("DELETE FROM availability_holds WHERE id = $1 AND expires_at <= clock_timestamp()")) {
        const hid = String(params[0]);
        const hold = state.holds.get(hid);
        if (hold && Date.parse(hold.expiresAt) <= Date.now()) {
          state.holds.delete(hid);
          undoActions.push(() => state.holds.set(hid, hold));
          return { rows: [], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      if (n.startsWith("SELECT id, availability_id, interviewer_id, start_time, end_time FROM availability_holds WHERE id = $1")) {
        const hold = state.holds.get(String(params[0]));
        return {
          rows: hold
            ? [
                {
                  id: hold.id,
                  availability_id: hold.availabilityId,
                  interviewer_id: hold.interviewerId,
                  start_time: hold.startTime,
                  end_time: hold.endTime,
                },
              ]
            : [],
        };
      }

      if (n.includes("FROM availability_holds") && n.includes("FOR UPDATE")) {
        const rows = [];
        if (n.includes("WHERE id = $1")) {
          const hold = state.holds.get(String(params[0]));
          if (hold) rows.push(hold);
        } else if (n.includes("start_time = $2::timestamptz")) {
          for (const hold of state.holds.values()) {
            if (
              String(hold.availabilityId) === String(params[0]) &&
              Date.parse(hold.startTime) === Date.parse(params[1]) &&
              Date.parse(hold.endTime) === Date.parse(params[2])
            ) {
              rows.push(hold);
            }
          }
        } else if (
          n.includes("expires_at > clock_timestamp()") &&
          n.includes("interviewer_id = $1")
        ) {
          const [intId, candId, s, e] = params;
          for (const hold of state.holds.values()) {
            if (
              Date.parse(hold.expiresAt) > Date.now() &&
              (String(hold.interviewerId) === String(intId) ||
                String(hold.candidateId) === String(candId)) &&
              overlaps(hold.startTime, hold.endTime, s, e)
            ) {
              rows.push(hold);
            }
          }
        } else {
          for (const hold of state.holds.values()) {
            if (String(hold.availabilityId) === String(params[0])) {
              rows.push(hold);
            }
          }
        }
        return {
          rows: rows.map((h) => ({
            id: h.id,
            availability_id: h.availabilityId,
            interviewer_id: h.interviewerId,
            candidate_id: h.candidateId,
            start_time: h.startTime,
            end_time: h.endTime,
            event_id: h.eventId,
            round_id: h.roundId,
            expires_at: h.expiresAt,
            created_at: h.createdAt,
            is_active: Date.parse(h.expiresAt) > Date.now(),
          })),
        };
      }

      if (n.includes("FROM availability_holds") && n.includes("WHERE availability_id = $1")) {
        const active = [...state.holds.values()].filter(
          (h) => String(h.availabilityId) === String(params[0]) && Date.parse(h.expiresAt) > Date.now()
        );
        return { rows: active.map((h) => ({ availability_id: h.availabilityId })) };
      }

      if (n.includes("FROM rooms") && n.includes("NOT EXISTS")) {
        const [s, e] = params;
        const rooms = [...state.rooms.values()].sort((a, b) => Number(a.id) - Number(b.id));
        const free = rooms.find((room) => {
          const busyBooking = [...state.bookings.values()].some(
            (b) =>
              b.status === "confirmed" &&
              String(b.roomId) === String(room.id) &&
              overlaps(b.startTime, b.endTime, s, e)
          );
          const busyHold = [...state.holds.values()].some(
            (h) =>
              Date.parse(h.expiresAt) > Date.now() &&
              String(h.roomId) === String(room.id) &&
              overlaps(h.startTime, h.endTime, s, e)
          );
          return !busyBooking && !busyHold;
        });
        return { rows: free ? [{ id: free.id, name: free.name }] : [] };
      }

      if (n.startsWith("SELECT id, name FROM rooms")) {
        return {
          rows: [...state.rooms.values()]
            .sort((a, b) => Number(a.id) - Number(b.id))
            .map((r) => ({ id: r.id, name: r.name })),
        };
      }

      if (n.startsWith("SELECT name FROM rooms WHERE id = $1")) {
        const room = state.rooms.get(String(params[0]));
        return { rows: room ? [{ name: room.name }] : [] };
      }

      if (n.startsWith("INSERT INTO notifications")) {
        const [userId, type, title, message, eventId] = params;
        const notif = { userId, type, title, message, eventId };
        state.notifications.push(notif);
        undoActions.push(() => state.notifications.pop());
        return { rows: [] };
      }

      if (n.includes("INSERT INTO availability_holds")) {
        const [availId, intId, candId, s, e, eventId, roundId, roomId] = params;
        const id = String(state.nextHoldId++);
        const createdAt = new Date().toISOString();
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
        const hold = {
          id,
          availabilityId: String(availId),
          interviewerId: intId,
          candidateId: candId,
          startTime: s,
          endTime: e,
          eventId: eventId ?? null,
          roundId: roundId ?? null,
          roomId: roomId ?? null,
          createdAt,
          expiresAt,
        };
        state.holds.set(id, hold);
        undoActions.push(() => state.holds.delete(id));
        return {
          rows: [
            {
              id,
              availability_id: hold.availabilityId,
              interviewer_id: hold.interviewerId,
              candidate_id: hold.candidateId,
              start_time: hold.startTime,
              end_time: hold.endTime,
              event_id: hold.eventId,
              round_id: hold.roundId,
              room_id: hold.roomId,
              expires_at: hold.expiresAt,
              created_at: hold.createdAt,
            },
          ],
        };
      }

      if (n.startsWith("SELECT id FROM interview_bookings WHERE event_id = $1")) {
        const found = [...state.bookings.values()].filter(
          (b) =>
            b.status === "confirmed" &&
            String(b.eventId) === String(params[0]) &&
            String(b.candidateId) === String(params[1]) &&
            b.roundId === params[2]
        );
        return { rows: found.map((b) => ({ id: b.id })) };
      }

      if (n.startsWith("SELECT id FROM interview_bookings WHERE availability_id = $1 AND status = 'confirmed'")) {
        const found = [...state.bookings.values()].filter(
          (b) => b.status === "confirmed" && String(b.availabilityId) === String(params[0])
        );
        return { rows: found.map((b) => ({ id: b.id })) };
      }

      if (n.includes("FROM interview_bookings") && n.includes("tstzrange")) {
        const [intId, candId, s, e] = params;
        const found = [...state.bookings.values()].filter(
          (b) =>
            b.status === "confirmed" &&
            (String(b.interviewerId) === String(intId) ||
              String(b.candidateId) === String(candId)) &&
            overlaps(b.startTime, b.endTime, s, e)
        );
        return {
          rows: found.map((b) => ({
            id: b.id,
            interviewer_id: b.interviewerId,
            candidate_id: b.candidateId,
          })),
        };
      }

      if (n.startsWith("INSERT INTO interview_bookings")) {
        const hid = String(params[0]);
        const candId = params[1];
        const hold = state.holds.get(hid);
        if (!hold || String(hold.candidateId) !== String(candId) || Date.parse(hold.expiresAt) <= Date.now()) {
          return { rows: [] };
        }
        if (expireHoldOnBookingInsert) {
          hold.expiresAt = new Date(Date.now() - 1000).toISOString();
          return { rows: [] };
        }
        const id = String(state.nextBookingId++);
        const booking = {
          id,
          availabilityId: hold.availabilityId,
          interviewerId: hold.interviewerId,
          candidateId: candId,
          startTime: hold.startTime,
          endTime: hold.endTime,
          eventId: hold.eventId,
          roundId: hold.roundId,
          roomId: hold.roomId ?? null,
          status: "confirmed",
          cancelledAt: null,
          cancelledBy: null,
          createdAt: new Date().toISOString(),
        };
        state.bookings.set(id, booking);
        undoActions.push(() => state.bookings.delete(id));
        return {
          rows: [
            {
              id,
              availability_id: booking.availabilityId,
              interviewer_id: booking.interviewerId,
              candidate_id: booking.candidateId,
              start_time: booking.startTime,
              end_time: booking.endTime,
              event_id: booking.eventId,
              round_id: booking.roundId,
              room_id: booking.roomId,
              status: booking.status,
              cancelled_at: booking.cancelledAt,
              created_at: booking.createdAt,
            },
          ],
        };
      }

      if (n.startsWith("DELETE FROM availability_holds WHERE id = $1 AND candidate_id = $2")) {
        if (failHoldDelete) {
          throw Object.assign(new Error("delete failed"), { code: "XX000" });
        }
        const hid = String(params[0]);
        const hold = state.holds.get(hid);
        if (hold && String(hold.candidateId) === String(params[1])) {
          state.holds.delete(hid);
          undoActions.push(() => state.holds.set(hid, hold));
          return { rows: [{ id: hid }] };
        }
        return { rows: [] };
      }

      if (n.startsWith("DELETE FROM interviewer_availability")) {
        const id = String(params[0]);
        const hasHistory = [...state.bookings.values()].some((b) => String(b.availabilityId) === id);
        if (hasHistory) {
          throw Object.assign(new Error("fk violation"), { code: "23503" });
        }
        state.slots.delete(id);
        return { rows: [{ id }] };
      }

      if (n.includes("FROM interview_bookings b LEFT JOIN events e")) {
        const booking = state.bookings.get(String(params[0]));
        if (!booking) return { rows: [] };
        const event = booking.eventId ? state.events.get(String(booking.eventId)) : null;
        return {
          rows: [
            {
              id: booking.id,
              candidate_id: booking.candidateId,
              interviewer_id: booking.interviewerId,
              event_id: booking.eventId,
              status: booking.status,
              is_future: Date.parse(booking.startTime) > Date.now(),
              event_coordinator_id: event ? event.coordinatorId : null,
            },
          ],
        };
      }

      if (n.startsWith("UPDATE interview_bookings SET status = 'cancelled'")) {
        const booking = state.bookings.get(String(params[0]));
        booking.status = "cancelled";
        booking.cancelledAt = new Date().toISOString();
        booking.cancelledBy = params[1];
        return {
          rows: [
            {
              id: booking.id,
              status: booking.status,
              cancelled_at: booking.cancelledAt,
              cancelled_by: booking.cancelledBy,
            },
          ],
        };
      }

      throw new Error(`Unexpected client query: ${n}`);
    },
    release() {
      released = true;
      releaseAllLocks();
    },
  };
};

before(async () => {
  process.env.JWT_SECRET = testJwtSecret;
  pool.connect = async () => createFakeClient();

  const app = express();
  app.use(express.json());
  app.use("/api/availability", availabilityRoutes);
  app.use("/api/bookings", bookingRoutes);
  app.use("/api/events", eventRoutes);
  server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  advisoryChain = new Map();
  lockEvents = [];
  failHoldDelete = false;
  expireHoldOnBookingInsert = false;
  state = {
    nextHoldId: 1,
    nextBookingId: 1,
    rooms: new Map(),
    notifications: [],
    slots: new Map([
      // 4-hour future window for interviewer 31
      ["1", { id: "1", interviewerId: 31, startTime: isoPlusHours(48), endTime: isoPlusHours(52) }],
      // Overlapping 4-hour future window for interviewer 32
      ["2", { id: "2", interviewerId: 32, startTime: isoPlusHours(48), endTime: isoPlusHours(52) }],
      // Already-started window ending in the future
      ["3", { id: "3", interviewerId: 31, startTime: isoPlusHours(-2), endTime: isoPlusHours(4) }],
      // Completely past window
      ["4", { id: "4", interviewerId: 31, startTime: isoPlusHours(-5), endTime: isoPlusHours(-3) }],
    ]),
    events: new Map([
      [
        "10",
        {
          id: "10",
          coordinatorId: 4,
          isActive: true,
          timeZone: "UTC",
          startDate: new Date(Date.now()).toISOString().slice(0, 10),
          endDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
            .toISOString()
            .slice(0, 10),
        },
      ],
    ]),
    workingHours: new Map([
      [
        "10",
        [
          "MONDAY",
          "TUESDAY",
          "WEDNESDAY",
          "THURSDAY",
          "FRIDAY",
          "SATURDAY",
          "SUNDAY",
        ].map((day) => ({
          day_of_week: day,
          start_time: "00:00:00",
          end_time: "23:59:59",
        })),
      ],
    ]),
    interviewerSkills: new Map([
      ["31", ["javascript", "react"]],
      ["32", ["javascript", "node"]],
    ]),
    rounds: new Map([
      ["10:screen", { durationMinutes: 60, requiredSkills: [] }],
    ]),
    enrollments: new Set(["10:21", "10:22"]),
    holds: new Map(),
    bookings: new Map(),
  };
  pool.query = async (sql, params = []) => {
    const n = sql.replace(/\s+/g, " ").trim();
    if (n.startsWith("DELETE FROM availability_holds WHERE id = $1 AND candidate_id = $2")) {
      const hid = String(params[0]);
      const hold = state.holds.get(hid);
      if (hold && String(hold.candidateId) === String(params[1]) && Date.parse(hold.expiresAt) > Date.now()) {
        state.holds.delete(hid);
        return { rows: [{ id: hid }] };
      }
      return { rows: [] };
    }
    if (n.startsWith("SELECT id FROM events WHERE id = $1 AND coordinator_id = $2")) {
      const ev = state.events.get(String(params[0]));
      return { rows: ev && String(ev.coordinatorId) === String(params[1]) ? [{ id: ev.id }] : [] };
    }
    if (n.includes("FROM interview_bookings b") && n.includes("WHERE b.candidate_id = $1")) {
      const rows = [...state.bookings.values()]
        .filter((b) => String(b.candidateId) === String(params[0]))
        .filter((b) => (params[1] ? b.status === params[1] : true))
        .map((b) => ({
          id: b.id,
          availability_id: b.availabilityId,
          interviewer_id: b.interviewerId,
          start_time: b.startTime,
          end_time: b.endTime,
          event_id: b.eventId,
          round_id: b.roundId,
          status: b.status,
          cancelled_at: b.cancelledAt,
        }));
      return { rows };
    }
    if (n.includes("FROM interview_bookings b JOIN users u ON u.id = b.candidate_id")) {
      const rows = [...state.bookings.values()]
        .filter((b) => String(b.interviewerId) === String(params[0]))
        .map((b) => ({
          id: b.id,
          availability_id: b.availabilityId,
          candidate_id: b.candidateId,
          candidate_name: "Test Candidate",
          candidate_email: "cand@example.invalid",
          start_time: b.startTime,
          end_time: b.endTime,
          event_id: b.eventId,
          round_id: b.roundId,
          status: b.status,
          cancelled_at: b.cancelledAt,
        }));
      return { rows };
    }
    if (n.includes("FROM interview_bookings b JOIN users cu ON cu.id = b.candidate_id")) {
      const rows = [...state.bookings.values()]
        .filter((b) => String(b.eventId) === String(params[0]))
        .map((b) => ({
          id: b.id,
          availability_id: b.availabilityId,
          candidate_id: b.candidateId,
          candidate_name: "Test Candidate",
          candidate_email: "cand@example.invalid",
          interviewer_id: b.interviewerId,
          interviewer_name: "Test Interviewer",
          interviewer_email: "int@example.invalid",
          round_id: b.roundId,
          start_time: b.startTime,
          end_time: b.endTime,
          status: b.status,
          cancelled_at: b.cancelledAt,
        }));
      return { rows };
    }
    throw new Error(`Unexpected pool query: ${n}`);
  };
});

after(async () => {
  pool.connect = originalConnect;
  pool.query = originalQuery;
  if (previousJwtSecret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = previousJwtSecret;
  }
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

test("booking routes enforce authentication and RBAC", async () => {
  assert.equal((await request("POST", "/api/bookings/holds", { body: { availabilityId: "1" } })).status, 401);
  assert.equal(
    (await request("POST", "/api/bookings/holds", {
      token: tokenFor(31, "interviewer"),
      body: { availabilityId: "1" },
    })).status,
    403
  );
  assert.equal(
    (await request("GET", "/api/bookings/interviewer", { token: tokenFor(21, "candidate") })).status,
    403
  );
  assert.equal(
    (await request("GET", "/api/events/10/bookings", { token: tokenFor(21, "candidate") })).status,
    403
  );
});

test("acquires separate candidate and interviewer advisory locks in deterministic order", async () => {
  const res = await request("POST", "/api/bookings/holds", {
    token: tokenFor(21, "candidate"),
    body: { availabilityId: "1" },
  });
  assert.equal(res.status, 201);
  assert.deepEqual(lockEvents, [
    { ns: CANDIDATE_LOCK_NAMESPACE, id: "21" },
    { ns: INTERVIEWER_LOCK_NAMESPACE, id: "31" },
  ]);
  assert.notEqual(CANDIDATE_LOCK_NAMESPACE, INTERVIEWER_LOCK_NAMESPACE);
});

test("supports multiple disjoint sub-interval bookings within one availability window", async () => {
  const cand1 = tokenFor(21, "candidate");
  const cand2 = tokenFor(22, "candidate");

  const h1 = await request("POST", "/api/bookings/holds", {
    token: cand1,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
    },
  });
  assert.equal(h1.status, 201);
  const c1 = await request("POST", "/api/bookings/confirm", {
    token: cand1,
    body: { holdId: (await h1.json()).hold.id },
  });
  assert.equal(c1.status, 201);

  // Adjacent [49, 50) inside same window succeeds
  const h2 = await request("POST", "/api/bookings/holds", {
    token: cand2,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(49),
      endTime: isoPlusHours(50),
    },
  });
  assert.equal(h2.status, 201);
  const c2 = await request("POST", "/api/bookings/confirm", {
    token: cand2,
    body: { holdId: (await h2.json()).hold.id },
  });
  assert.equal(c2.status, 201);
  assert.equal(state.bookings.size, 2);

  // Overlapping [48:30, 49:30) rejected with 409
  const overlapStart = new Date(Date.parse(isoPlusHours(48)) + 30 * 60 * 1000).toISOString();
  const overlapEnd = new Date(Date.parse(isoPlusHours(49)) + 30 * 60 * 1000).toISOString();
  const h3 = await request("POST", "/api/bookings/holds", {
    token: tokenFor(23, "candidate"),
    body: { availabilityId: "1", startTime: overlapStart, endTime: overlapEnd },
  });
  assert.equal(h3.status, 409);
});

test("prevents candidate overlapping holds across different interviewers concurrently", async () => {
  const cand = tokenFor(21, "candidate");
  const [first, second] = await Promise.all([
    request("POST", "/api/bookings/holds", {
      token: cand,
      body: { availabilityId: "1", startTime: isoPlusHours(48), endTime: isoPlusHours(49) },
    }),
    request("POST", "/api/bookings/holds", {
      token: cand,
      body: { availabilityId: "2", startTime: isoPlusHours(48), endTime: isoPlusHours(49) },
    }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  assert.equal(state.holds.size, 1);
});

test("allows future sub-interval inside an already-started window and rejects past interval", async () => {
  const cand = tokenFor(21, "candidate");
  const futureSub = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "3", startTime: isoPlusHours(2), endTime: isoPlusHours(3) },
  });
  assert.equal(futureSub.status, 201);

  const pastSub = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "3", startTime: isoPlusHours(-1), endTime: isoPlusHours(1) },
  });
  assert.equal(pastSub.status, 409);

  const outOfWindow = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "1", startTime: isoPlusHours(51), endTime: isoPlusHours(53) },
  });
  assert.equal(outOfWindow.status, 400);
});

test("validates event/round linkage, duration match, and duplicate confirmed rounds", async () => {
  const cand = tokenFor(21, "candidate");

  const mismatch = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(50),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(mismatch.status, 400);

  const roundWithoutEvent = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "1", roundId: "screen" },
  });
  assert.equal(roundWithoutEvent.status, 400);

  const unenrolled = await request("POST", "/api/bookings/holds", {
    token: tokenFor(99, "candidate"),
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(unenrolled.status, 404);

  const valid = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(valid.status, 201);
  const confirmed = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId: (await valid.json()).hold.id },
  });
  assert.equal(confirmed.status, 201);

  const duplicateRound = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "2",
      startTime: isoPlusHours(50),
      endTime: isoPlusHours(51),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(duplicateRound.status, 409);
});

test("hold release, expiry, backward-compatible confirm, and rollback on delete failure", async () => {
  const cand = tokenFor(21, "candidate");
  const holdRes = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "1" },
  });
  assert.equal(holdRes.status, 201);
  const holdId = (await holdRes.json()).hold.id;

  // Idempotent retry returns 200
  const retry = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: { availabilityId: "1" },
  });
  assert.equal(retry.status, 200);

  // Other candidate cannot release
  assert.equal(
    (await request("DELETE", `/api/bookings/holds/${holdId}`, { token: tokenFor(22, "candidate") })).status,
    404
  );

  // Owner releases
  assert.equal((await request("DELETE", `/api/bookings/holds/${holdId}`, { token: cand })).status, 200);
  assert.equal(state.holds.size, 0);

  // Rollback if hold deletion fails during confirm
  const h2 = await request("POST", "/api/bookings/holds", { token: cand, body: { availabilityId: "1" } });
  assert.equal(h2.status, 201);
  failHoldDelete = true;
  const failedConfirm = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { availabilityId: "1" },
  });
  assert.equal(failedConfirm.status, 500);
  assert.equal(state.bookings.size, 0);
  failHoldDelete = false;

  // Expired hold returns 410
  expireHoldOnBookingInsert = true;
  const expired = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { availabilityId: "1" },
  });
  assert.equal(expired.status, 410);
});

test("booking cancellation permissions, past booking rejection, and views", async () => {
  const cand = tokenFor(21, "candidate");
  const hold = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
      eventId: "10",
      roundId: "screen",
    },
  });
  const confirm = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId: (await hold.json()).hold.id },
  });
  const bookingId = (await confirm.json()).booking.id;

  // Views
  const me = await (await request("GET", "/api/bookings/me", { token: cand })).json();
  assert.equal(me.bookings.length, 1);
  assert.equal(me.bookings[0].eventId, "10");
  assert.equal(me.bookings[0].roundId, "screen");

  const intView = await (await request("GET", "/api/bookings/interviewer", { token: tokenFor(31, "interviewer") })).json();
  assert.equal(intView.bookings.length, 1);
  assert.equal(intView.bookings[0].candidateEmail, "cand@example.invalid");

  const coordView = await (await request("GET", "/api/events/10/bookings", { token: tokenFor(4, "coordinator") })).json();
  assert.equal(coordView.bookings.length, 1);

  // Wrong coordinator sees 404
  assert.equal((await request("GET", "/api/events/10/bookings", { token: tokenFor(99, "coordinator") })).status, 404);

  // Unauthorized cancellations rejected with 403
  assert.equal((await request("DELETE", `/api/bookings/${bookingId}`, { token: tokenFor(22, "candidate") })).status, 403);
  assert.equal((await request("DELETE", `/api/bookings/${bookingId}`, { token: tokenFor(32, "interviewer") })).status, 403);
  assert.equal((await request("DELETE", `/api/bookings/${bookingId}`, { token: tokenFor(99, "coordinator") })).status, 403);

  // Owning coordinator cancels
  const cancelled = await request("DELETE", `/api/bookings/${bookingId}`, { token: tokenFor(4, "coordinator") });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).booking.status, "cancelled");

  // Re-cancel returns 409
  assert.equal((await request("DELETE", `/api/bookings/${bookingId}`, { token: cand })).status, 409);

  // Past booking cannot be cancelled
  state.bookings.set("999", {
    id: "999",
    availabilityId: "4",
    interviewerId: 31,
    candidateId: 21,
    startTime: isoPlusHours(-4),
    endTime: isoPlusHours(-3),
    eventId: "10",
    roundId: "screen",
    status: "confirmed",
    cancelledAt: null,
  });
  assert.equal((await request("DELETE", "/api/bookings/999", { token: cand })).status, 409);

  // Cancelled slot can be re-booked by another candidate
  const rehold = await request("POST", "/api/bookings/holds", {
    token: tokenFor(22, "candidate"),
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
    },
  });
  assert.equal(rehold.status, 201);
});

test("availability deletion blocks when confirmed booking exists", async () => {
  const cand = tokenFor(21, "candidate");
  const h = await request("POST", "/api/bookings/holds", { token: cand, body: { availabilityId: "1" } });
  await request("POST", "/api/bookings/confirm", { token: cand, body: { holdId: (await h.json()).hold.id } });

  const blocked = await request("DELETE", "/api/availability/1", { token: tokenFor(31, "interviewer") });
  assert.equal(blocked.status, 409);

  const free = await request("DELETE", "/api/availability/2", { token: tokenFor(32, "interviewer") });
  assert.equal(free.status, 200);
});

test("H1: confirmBooking revalidates event active status and enrollment before confirming", async () => {
  const cand = tokenFor(21, "candidate");
  const holdRes = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(holdRes.status, 201);
  const holdId = (await holdRes.json()).hold.id;

  // Candidate unenrolled after hold creation -> confirmation rejected with 409
  state.enrollments.delete("10:21");
  const unenrolledConfirm = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId },
  });
  assert.equal(unenrolledConfirm.status, 409);
  assert.equal(state.bookings.size, 0);

  // Restore enrollment, deactivate event -> still rejected with 409
  state.enrollments.add("10:21");
  state.events.get("10").isActive = false;
  const inactiveConfirm = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId },
  });
  assert.equal(inactiveConfirm.status, 409);
  assert.equal(state.bookings.size, 0);
});

test("H3: deleting availability with cancelled booking history returns accurate 409 message", async () => {
  const cand = tokenFor(21, "candidate");
  const h = await request("POST", "/api/bookings/holds", { token: cand, body: { availabilityId: "1" } });
  const c = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId: (await h.json()).hold.id },
  });
  const bookingId = (await c.json()).booking.id;
  const cancelRes = await request("DELETE", `/api/bookings/${bookingId}`, { token: cand });
  assert.equal(cancelRes.status, 200);

  const delRes = await request("DELETE", "/api/availability/1", {
    token: tokenFor(31, "interviewer"),
  });
  assert.equal(delRes.status, 409);
  const delBody = await delRes.json();
  assert.match(delBody.message, /cancelled bookings/i);
  assert.equal(delBody.message.includes("confirmed booking"), false);
});

test("H4: idempotent hold retry rejects mismatched eventId or roundId with 409", async () => {
  const cand = tokenFor(21, "candidate");
  const h1 = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
    },
  });
  assert.equal(h1.status, 201);

  const mismatch = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(mismatch.status, 409);
  // Existing hold must remain unlinked
  assert.equal([...state.holds.values()][0].eventId, null);
  assert.equal([...state.holds.values()][0].roundId, null);
});

test("M2: confirmBooking rejects mismatched holdId and availabilityId/times with 400", async () => {
  const cand = tokenFor(21, "candidate");
  const h = await request("POST", "/api/bookings/holds", {
    token: cand,
    body: {
      availabilityId: "1",
      startTime: isoPlusHours(48),
      endTime: isoPlusHours(49),
    },
  });
  const holdId = (await h.json()).hold.id;

  const wrongAvail = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId, availabilityId: "2" },
  });
  assert.equal(wrongAvail.status, 400);

  const wrongTimes = await request("POST", "/api/bookings/confirm", {
    token: cand,
    body: { holdId, startTime: isoPlusHours(49), endTime: isoPlusHours(50) },
  });
  assert.equal(wrongTimes.status, 400);
});

test("M3: stale expired hold alongside active hold on same interval does not cause ambiguous error", async () => {
  const start = isoPlusHours(48);
  const end = isoPlusHours(49);
  state.holds.set("100", {
    id: "100",
    availabilityId: "1",
    interviewerId: 31,
    candidateId: 21,
    startTime: start,
    endTime: end,
    eventId: null,
    roundId: null,
    createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    expiresAt: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  });
  state.holds.set("101", {
    id: "101",
    availabilityId: "1",
    interviewerId: 31,
    candidateId: 22,
    startTime: start,
    endTime: end,
    eventId: null,
    roundId: null,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
  });

  // Candidate 21 sees held by another candidate (NOT "Multiple holds exist")
  const cand1Confirm = await request("POST", "/api/bookings/confirm", {
    token: tokenFor(21, "candidate"),
    body: { availabilityId: "1", startTime: start, endTime: end },
  });
  assert.equal(cand1Confirm.status, 409);
  assert.match((await cand1Confirm.json()).message, /another candidate/i);

  // Candidate 22 cleanly confirms their active hold
  const cand2Confirm = await request("POST", "/api/bookings/confirm", {
    token: tokenFor(22, "candidate"),
    body: { availabilityId: "1", startTime: start, endTime: end },
  });
  assert.equal(cand2Confirm.status, 201);
});

test("POST /api/bookings/holds enforces event working hours and round required skills", async () => {
  state.events.set("10", {
    id: "10",
    coordinatorId: 4,
    isActive: true,
    timeZone: "UTC",
    startDate: "2027-02-01",
    endDate: "2027-02-01",
  });
  state.workingHours.set("10", [
    { day_of_week: "MONDAY", start_time: "09:00:00", end_time: "11:00:00" },
  ]);
  state.rounds.set("10:screen", {
    durationMinutes: 60,
    requiredSkills: ["React", "TypeScript"],
  });
  state.slots.set("1", {
    id: "1",
    interviewerId: 31,
    startTime: "2027-02-01T08:00:00.000Z",
    endTime: "2027-02-01T12:00:00.000Z",
  });

  // Outside working hours (08:00-09:00)
  const outsideHours = await request("POST", "/api/bookings/holds", {
    token: tokenFor(21, "candidate"),
    body: {
      availabilityId: "1",
      startTime: "2027-02-01T08:00:00.000Z",
      endTime: "2027-02-01T09:00:00.000Z",
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(outsideHours.status, 400);
  assert.match((await outsideHours.json()).message, /working hours/i);

  // Inside working hours, but interviewer 31 lacks TypeScript
  state.interviewerSkills.set("31", ["react"]);
  const missingSkills = await request("POST", "/api/bookings/holds", {
    token: tokenFor(21, "candidate"),
    body: {
      availabilityId: "1",
      startTime: "2027-02-01T09:00:00.000Z",
      endTime: "2027-02-01T10:00:00.000Z",
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(missingSkills.status, 400);
  assert.match((await missingSkills.json()).message, /required skills/i);

  // Interviewer 31 has all required skills -> 201
  state.interviewerSkills.set("31", ["TypeScript", "react"]);
  const okHold = await request("POST", "/api/bookings/holds", {
    token: tokenFor(21, "candidate"),
    body: {
      availabilityId: "1",
      startTime: "2027-02-01T09:00:00.000Z",
      endTime: "2027-02-01T10:00:00.000Z",
      eventId: "10",
      roundId: "screen",
    },
  });
  assert.equal(okHold.status, 201);
});

test("room reservation on hold/confirm, 409 when all rooms busy, and notifications on confirm & cancel", async () => {
  state.rooms.set("1", { id: "1", name: "Room Alpha" });
  const start = isoPlusHours(48);
  const end = isoPlusHours(49);

  // Candidate 21 holds slot 1 -> gets Room Alpha
  const hold1 = await request("POST", "/api/bookings/holds", {
    token: tokenFor(21, "candidate"),
    body: { availabilityId: "1", startTime: start, endTime: end },
  });
  assert.equal(hold1.status, 201);
  const hold1Body = await hold1.json();
  assert.equal(hold1Body.hold.roomId, "1");
  assert.equal(hold1Body.hold.roomName, "Room Alpha");

  // Candidate 22 tries to hold slot 2 at the same time -> only 1 room exists -> 409
  const hold2 = await request("POST", "/api/bookings/holds", {
    token: tokenFor(22, "candidate"),
    body: { availabilityId: "2", startTime: start, endTime: end },
  });
  assert.equal(hold2.status, 409);
  assert.equal((await hold2.json()).message, "No room is free at this time.");

  // Candidate 21 confirms -> booking gets Room Alpha + notifications for candidate 21 and interviewer 31
  const confirmed = await request("POST", "/api/bookings/confirm", {
    token: tokenFor(21, "candidate"),
    body: { holdId: hold1Body.hold.id },
  });
  assert.equal(confirmed.status, 201);
  const confirmedBody = await confirmed.json();
  assert.equal(confirmedBody.booking.roomId, "1");
  assert.equal(confirmedBody.booking.roomName, "Room Alpha");

  const confirmNotifUsers = state.notifications
    .filter((n) => n.type === "booking_confirmed")
    .map((n) => String(n.userId));
  assert.deepEqual(confirmNotifUsers.sort(), ["21", "31"]);

  // Candidate 21 cancels -> interviewer 31 gets booking_cancelled notification, candidate 21 does not
  const cancelled = await request("DELETE", `/api/bookings/${confirmedBody.booking.id}`, {
    token: tokenFor(21, "candidate"),
  });
  assert.equal(cancelled.status, 200);
  const cancelNotifUsers = state.notifications
    .filter((n) => n.type === "booking_cancelled")
    .map((n) => String(n.userId));
  assert.deepEqual(cancelNotifUsers, ["31"]);
});
