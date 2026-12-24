/**
 * Guarded Phase 3 PostgreSQL integration tests (excluded from `npm test`).
 *
 * Requires:
 *   - TRIALKEEPER_PG_INTEGRATION=1
 *   - DATABASE_URL targeting loopback 127.0.0.1/localhost/::1 and `trialkeeper_local`
 *   - Migrations 000 through 005 applied to `trialkeeper_local`
 *
 * Trigger-safety & cleanup design:
 *   - This suite NEVER runs `ALTER TABLE ... DISABLE TRIGGER` or bypasses any
 *     migration 005 immutability or delete-protection trigger.
 *   - Tests 1–3 leave ZERO leftover rows in `trialkeeper_local`:
 *       * Tests 1–2 create only deletable `draft` schedules / config rows and
 *         remove strictly their own IDs in `after()` via normal DML.
 *       * Test 3 exercises published/discarded/superseded immutability triggers,
 *         exclusion constraints, and FK ON DELETE rules inside a single
 *         `BEGIN ... SAVEPOINT ... ROLLBACK` transaction.
 *   - Test 4 executes real multi-connection HTTP publish / discard concurrency
 *     races, which necessarily commit immutable `published`/`discarded` rows
 *     protected by migration 005. It is therefore explicitly opt-in via
 *     `TRIALKEEPER_PG_TEST_ALLOW_IMMUTABLE_ROWS=1`, isolated to its own
 *     UUID-tagged synthetic fixtures, and prints the exact retained IDs.
 */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const path = require("node:path");
const { after, before, test } = require("node:test");
const express = require("express");
const jwt = require("jsonwebtoken");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });
const { assertSafeLocalPgIntegration } = require("./helpers/pgTestGuard");

const guard = assertSafeLocalPgIntegration(process.env);
const enabled = guard.enabled;
const allowImmutableRows = process.env.TRIALKEEPER_PG_TEST_ALLOW_IMMUTABLE_ROWS === "1";
const pool = enabled ? require("../src/config/db") : null;
const eventRoutes = enabled ? require("../src/routes/eventRoutes") : null;
const scheduleRoutes = enabled ? require("../src/routes/scheduleRoutes") : null;
const originalFetch = global.fetch;

let server;
let baseUrl;
let previousJwtSecret;
let schemaReady = false;

// Deletable test-owned IDs cleaned up normally in `after()` with all triggers enabled.
const ownedUserIds = [];
const ownedEventIds = [];
const ownedAvailabilityIds = [];

// Intentionally retained synthetic fixtures created only when Test 4 is explicitly enabled.
const retainedImmutableFixtures = [];

const tokenFor = (userId, role = "coordinator") =>
  jwt.sign({ userId, role }, process.env.JWT_SECRET, { expiresIn: "5m" });

const request = (method, route, { token, body } = {}) => {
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

const createUser = async (role, label, skillTags = [], { retained = false } = {}) => {
  const email = `p3-pg-${label}-${crypto.randomUUID()}@example.invalid`;
  const result = await pool.query(
    `INSERT INTO users (name, email, password_hash, role, skill_tags)
     VALUES ($1, $2, 'test-only-unusable-hash', $3, $4)
     RETURNING id`,
    [`Phase 3 PG ${label}`, email, role, skillTags]
  );
  const id = result.rows[0].id;
  if (!retained) {
    ownedUserIds.push(id);
  }
  return id;
};

const createEventFixture = async ({
  coordinatorId,
  dayOffset = 5,
  candidateBuffer = 0,
  interviewerBuffer = 0,
  workingStart = "09:00",
  workingEnd = "12:00",
  rounds = [{ roundId: "screen", order: 1, durationMinutes: 30, requiredSkills: ["JavaScript"] }],
  retained = false,
} = {}) => {
  const dateResult = await pool.query(
    `SELECT (CURRENT_DATE + $1::integer)::date::text AS event_date,
            upper(to_char(CURRENT_DATE + $1::integer, 'FMDay')) AS day_of_week`,
    [dayOffset]
  );
  const { event_date: eventDate, day_of_week: dayOfWeek } = dateResult.rows[0];

  const eventResult = await pool.query(
    `INSERT INTO events
       (coordinator_id, name, time_zone, start_date, end_date,
        candidate_buffer_minutes, interviewer_buffer_minutes)
     VALUES ($1, $2, 'UTC', $3, $3, $4, $5)
     RETURNING id`,
    [
      coordinatorId,
      `Phase 3 PG event ${crypto.randomUUID()}`,
      eventDate,
      candidateBuffer,
      interviewerBuffer,
    ]
  );
  const eventId = String(eventResult.rows[0].id);
  if (!retained) {
    ownedEventIds.push(eventId);
  }

  const whResult = await pool.query(
    `INSERT INTO event_working_hours (event_id, day_of_week, start_time, end_time)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [eventId, dayOfWeek, workingStart, workingEnd]
  );

  for (const round of rounds) {
    await pool.query(
      `INSERT INTO event_rounds
         (event_id, round_id, round_order, duration_minutes, required_skills)
       VALUES ($1, $2, $3, $4, $5)`,
      [eventId, round.roundId, round.order, round.durationMinutes, round.requiredSkills]
    );
  }

  return {
    eventId,
    eventDate,
    dayOfWeek,
    workingHourId: String(whResult.rows[0].id),
  };
};

const enrollWithAvailability = async (eventId, candidateId, startTs, endTs) => {
  await pool.query(
    "INSERT INTO event_candidates (event_id, candidate_id) VALUES ($1, $2)",
    [eventId, candidateId]
  );
  if (startTs && endTs) {
    await pool.query(
      `INSERT INTO event_candidate_availability
         (event_id, candidate_id, start_time, end_time)
       VALUES ($1, $2, $3::timestamptz, $4::timestamptz)`,
      [eventId, candidateId, startTs, endTs]
    );
  }
};

const createInterviewerSlot = async (interviewerId, startTs, endTs, { retained = false } = {}) => {
  const result = await pool.query(
    `INSERT INTO interviewer_availability (interviewer_id, start_time, end_time)
     VALUES ($1, $2::timestamptz, $3::timestamptz)
     RETURNING id`,
    [interviewerId, startTs, endTs]
  );
  const id = String(result.rows[0].id);
  if (!retained) {
    ownedAvailabilityIds.push(id);
  }
  return id;
};

const expectRejectionWithSavepoint = async (client, savepointName, action, checkError) => {
  await client.query(`SAVEPOINT ${savepointName}`);
  let capturedError = null;
  try {
    await action();
  } catch (error) {
    capturedError = error;
  }

  if (capturedError) {
    await client.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
    await client.query(`RELEASE SAVEPOINT ${savepointName}`);
    assert.ok(
      checkError(capturedError),
      `Unexpected error for ${savepointName}: code=${capturedError.code} constraint=${capturedError.constraint} message=${capturedError.message}`
    );
    return;
  }

  await client.query(`RELEASE SAVEPOINT ${savepointName}`);
  assert.fail(`Expected ${savepointName} to reject.`);
};

const waitForPidBlockedOnLock = async (backendPid, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await pool.query(
      `SELECT wait_event_type, state
       FROM pg_stat_activity
       WHERE pid = $1`,
      [backendPid]
    );
    if (
      res.rows.length === 1 &&
      res.rows[0].state === "active" &&
      res.rows[0].wait_event_type === "Lock"
    ) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for backend PID ${backendPid} to block on a PostgreSQL lock.`);
};

const cleanupOwnedData = async () => {
  if (ownedEventIds.length === 0 && ownedAvailabilityIds.length === 0 && ownedUserIds.length === 0) {
    return;
  }

  // Normal DML cleanup with ALL migration 005 triggers enabled.
  // Surfaces any cleanup failure directly rather than swallowing errors.
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");

    if (ownedEventIds.length > 0) {
      await client.query(
        "DELETE FROM availability_holds WHERE event_id = ANY($1::bigint[])",
        [ownedEventIds]
      );
      await client.query(
        "DELETE FROM interview_bookings WHERE event_id = ANY($1::bigint[])",
        [ownedEventIds]
      );
    }
    if (ownedAvailabilityIds.length > 0) {
      await client.query(
        "DELETE FROM availability_holds WHERE availability_id = ANY($1::bigint[])",
        [ownedAvailabilityIds]
      );
      await client.query(
        "DELETE FROM interview_bookings WHERE availability_id = ANY($1::bigint[])",
        [ownedAvailabilityIds]
      );
    }

    if (ownedEventIds.length > 0 && schemaReady) {
      await client.query(
        "DELETE FROM schedule_unscheduled WHERE event_id = ANY($1::bigint[])",
        [ownedEventIds]
      );
      await client.query(
        "DELETE FROM schedule_assignments WHERE event_id = ANY($1::bigint[])",
        [ownedEventIds]
      );
      await client.query(
        "DELETE FROM schedules WHERE event_id = ANY($1::bigint[])",
        [ownedEventIds]
      );
    }

    if (ownedAvailabilityIds.length > 0) {
      await client.query(
        "DELETE FROM interviewer_availability WHERE id = ANY($1::bigint[])",
        [ownedAvailabilityIds]
      );
    }
    if (ownedEventIds.length > 0) {
      await client.query(
        "DELETE FROM events WHERE id = ANY($1::bigint[])",
        [ownedEventIds]
      );
    }
    if (ownedUserIds.length > 0) {
      await client.query(
        "DELETE FROM users WHERE id = ANY($1::integer[])",
        [ownedUserIds]
      );
    }

    await client.query("COMMIT");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
};

before(async () => {
  if (!enabled) {
    return;
  }

  previousJwtSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET ||= `p3-pg-${crypto.randomUUID()}`;

  const schemaCheck = await pool.query(
    `SELECT count(*)::int AS table_count
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])`,
    [["schedules", "schedule_assignments", "schedule_unscheduled", "interview_bookings"]]
  );
  const colCheck = await pool.query(
    `SELECT count(*)::int AS col_count
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'interview_bookings'
       AND column_name = 'source_schedule_id'`
  );
  schemaReady =
    schemaCheck.rows[0].table_count === 4 && colCheck.rows[0].col_count === 1;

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

after(async () => {
  global.fetch = originalFetch;
  if (!enabled) {
    return;
  }
  try {
    await cleanupOwnedData();
    if (retainedImmutableFixtures.length > 0) {
      console.log(
        "Retained immutable Phase 3 integration fixtures (protected by migration 005 triggers):",
        JSON.stringify(retainedImmutableFixtures)
      );
    }
  } finally {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    if (previousJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwtSecret;
    }
  }
});

const skipReason = () => {
  if (!enabled) {
    return guard.reason;
  }
  if (!schemaReady) {
    return "Apply 007_schedule_drafts_and_publishing.sql before running Phase 3 PG integration tests.";
  }
  return false;
};

test("Phase 3 PG: draft persistence, versioning, retrieval, microsecond rounding, and round-deletion 409", async (t) => {
  const reason = skipReason();
  if (reason) {
    t.skip(reason);
    return;
  }

  const coordinator = await createUser("coordinator", "coord-draft");
  const otherCoordinator = await createUser("coordinator", "other-coord-draft");
  const candOne = await createUser("candidate", "cand-1");
  const candNoAvail = await createUser("candidate", "cand-no-avail");
  const interviewer = await createUser("interviewer", "int-1", ["JavaScript"]);

  const { eventId, eventDate } = await createEventFixture({ coordinatorId: coordinator, dayOffset: 5 });
  await enrollWithAvailability(
    eventId,
    candOne,
    `${eventDate} 09:00:00.000500+00`,
    `${eventDate} 12:00:00.000500+00`
  );
  await enrollWithAvailability(eventId, candNoAvail, null, null);
  const slotId = await createInterviewerSlot(
    interviewer,
    `${eventDate} 09:00:00.000500+00`,
    `${eventDate} 12:00:00.000500+00`
  );

  let lastSolverRequest;
  global.fetch = async (_url, options) => {
    lastSolverRequest = JSON.parse(options.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "success",
        message: "All required interviews were scheduled.",
        schedule: [{
          candidateId: String(candOne),
          interviewerId: String(interviewer),
          roundId: "screen",
          startTime: `${eventDate}T09:05:00Z`,
          endTime: `${eventDate}T09:35:00Z`,
        }],
        unscheduled: [],
        errors: [],
      }),
    };
  };

  // Concurrent draft generations allocate distinct versions cleanly under PostgreSQL FOR NO KEY UPDATE.
  const [g1, g2] = await Promise.all([
    request("POST", "/api/schedules/generate", {
      token: tokenFor(coordinator),
      body: { eventId },
    }),
    request("POST", "/api/schedules/generate", {
      token: tokenFor(coordinator),
      body: { eventId },
    }),
  ]);
  const [b1, b2] = await Promise.all([g1.json(), g2.json()]);
  assert.equal(g1.status, 200);
  assert.equal(g2.status, 200);
  assert.deepEqual([b1.version, b2.version].sort((a, b) => a - b), [1, 2]);
  assert.equal(b1.status, "partial");
  assert.equal(b1.draftStatus, "draft");

  // Verify inward microsecond rounding sent to solver.
  assert.equal(
    lastSolverRequest.interviewers[0].availabilityIntervals[0].startTime,
    `${eventDate}T09:00:00.001Z`
  );
  assert.equal(
    lastSolverRequest.interviewers[0].availabilityIntervals[0].endTime,
    `${eventDate}T12:00:00.000Z`
  );

  // Verify latest draft, metadata-only descending history, and unauthorized access.
  const latestRes = await request("GET", `/api/events/${eventId}/schedules/latest`, {
    token: tokenFor(coordinator),
  });
  assert.equal(latestRes.status, 200);
  const latest = (await latestRes.json()).schedule;
  assert.equal(latest.version, 2);
  assert.equal(latest.assignments.length, 1);
  assert.equal(latest.assignments[0].availabilityId, slotId);
  assert.equal(latest.unscheduled.length, 1);
  assert.equal(latest.unscheduled[0].reasonCode, "NO_AVAILABILITY");

  const histRes = await request("GET", `/api/events/${eventId}/schedules`, {
    token: tokenFor(coordinator),
  });
  const hist = (await histRes.json()).schedules;
  assert.deepEqual(hist.map((s) => s.version), [2, 1]);
  assert.ok(hist.every((s) => !("assignments" in s)));

  assert.equal(
    (await request("GET", `/api/schedules/${latest.id}`, { token: tokenFor(otherCoordinator) })).status,
    404
  );

  // Round deletion blocked by draft schedule returns 409 ROUND_IN_USE with accurate message.
  const roundDelRes = await request("DELETE", `/api/events/${eventId}/rounds/screen`, {
    token: tokenFor(coordinator),
  });
  assert.equal(roundDelRes.status, 409);
  const roundDelBody = await roundDelRes.json();
  assert.equal(roundDelBody.error.code, "ROUND_IN_USE");
  assert.equal(
    roundDelBody.error.message,
    "Interview round cannot be deleted while bookings or schedules reference it."
  );

  // Direct duplicate version insert blocked by UNIQUE (event_id, version).
  await assert.rejects(
    pool.query(
      `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
       VALUES ($1, $2, 'draft', 'success', 'dup', 1)`,
      [eventId, coordinator]
    ),
    (err) => err.code === "23505" && err.constraint === "schedules_event_version_key"
  );

  // Pre-check publish conflict rollback leaves 0 bookings and draft stays `draft` (deletable).
  const blockerId = (
    await pool.query(
      `INSERT INTO interview_bookings
         (availability_id, interviewer_id, candidate_id, start_time, end_time, status)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, 'confirmed')
       RETURNING id`,
      [slotId, interviewer, candOne, `${eventDate} 09:05:00+00`, `${eventDate} 09:35:00+00`]
    )
  ).rows[0].id;
  const conflictRes = await request("POST", `/api/schedules/${latest.id}/publish`, {
    token: tokenFor(coordinator),
  });
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).error.code, "PUBLISH_CONFLICT");
  assert.equal(
    (await pool.query("SELECT status FROM schedules WHERE id = $1", [latest.id])).rows[0].status,
    "draft"
  );
  await pool.query("DELETE FROM interview_bookings WHERE id = $1", [blockerId]);

  // Migration 005 containment check: microsecond start_time outside slot fails trigger (23514).
  await assert.rejects(
    pool.query(
      `INSERT INTO interview_bookings
         (availability_id, interviewer_id, candidate_id, start_time, end_time, status)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, 'confirmed')`,
      [slotId, interviewer, candOne, `${eventDate} 09:00:00+00`, `${eventDate} 09:30:00+00`]
    ),
    (err) => err.code === "23514"
  );
});

test("Phase 3 PG: deterministic lock compatibility (FOR NO KEY UPDATE vs FK FOR KEY SHARE, round creation, config FOR SHARE)", async (t) => {
  const reason = skipReason();
  if (reason) {
    t.skip(reason);
    return;
  }

  const coordinator = await createUser("coordinator", "coord-lock");
  const cand = await createUser("candidate", "lock-cand");
  const interviewer = await createUser("interviewer", "lock-int", ["JavaScript"]);
  const { eventId, eventDate, workingHourId } = await createEventFixture({ coordinatorId: coordinator, dayOffset: 6 });
  await enrollWithAvailability(eventId, cand, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`);
  const slotId = await createInterviewerSlot(interviewer, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`);

  // 1. FOR NO KEY UPDATE on events does NOT block Phase 2 FK FOR KEY SHARE booking insert.
  const holderA = await pool.connect();
  const writerB = await pool.connect();
  try {
    await holderA.query("BEGIN");
    await holderA.query("SELECT id FROM events WHERE id = $1 FOR NO KEY UPDATE", [eventId]);

    await writerB.query("BEGIN");
    await writerB.query(
      `INSERT INTO interview_bookings
         (availability_id, interviewer_id, candidate_id, start_time, end_time, event_id, round_id, status)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, 'screen', 'confirmed')`,
      [slotId, interviewer, cand, `${eventDate} 09:00:00+00`, `${eventDate} 09:30:00+00`, eventId]
    );
    await writerB.query("ROLLBACK");
    await holderA.query("COMMIT");
  } finally {
    holderA.release();
    writerB.release();
  }

  // 2. Round creation blocks deterministically on events FOR NO KEY UPDATE until holder commits.
  const pubHolder = await pool.connect();
  const roundClient = await pool.connect();
  try {
    await pubHolder.query("BEGIN");
    await pubHolder.query("SELECT id FROM events WHERE id = $1 FOR NO KEY UPDATE", [eventId]);

    const roundPid = (await roundClient.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const roundInsertPromise = (async () => {
      await roundClient.query("BEGIN");
      await roundClient.query("SELECT id FROM events WHERE id = $1 AND coordinator_id = $2 FOR NO KEY UPDATE", [
        eventId, coordinator,
      ]);
      await roundClient.query(
        `INSERT INTO event_rounds (event_id, round_id, round_order, duration_minutes, required_skills)
         VALUES ($1, 'panel-race', 2, 45, ARRAY['JavaScript'])`,
        [eventId]
      );
      await roundClient.query("COMMIT");
    })();

    await waitForPidBlockedOnLock(roundPid);
    assert.equal(
      (await pool.query("SELECT 1 FROM event_rounds WHERE event_id = $1 AND round_id = 'panel-race'", [eventId])).rowCount,
      0
    );

    await pubHolder.query("COMMIT");
    await roundInsertPromise;
    assert.equal(
      (await pool.query("SELECT 1 FROM event_rounds WHERE event_id = $1 AND round_id = 'panel-race'", [eventId])).rowCount,
      1
    );
  } finally {
    pubHolder.release();
    roundClient.release();
  }

  // 3. event_rounds and event_working_hours FOR SHARE block concurrent UPDATE/DELETE.
  const cfgHolder = await pool.connect();
  const cfgUpdater = await pool.connect();
  try {
    await cfgHolder.query("BEGIN");
    await cfgHolder.query("SELECT round_id FROM event_rounds WHERE event_id = $1 FOR SHARE", [eventId]);
    await cfgHolder.query("SELECT id FROM event_working_hours WHERE event_id = $1 FOR SHARE", [eventId]);

    const updaterPid = (await cfgUpdater.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
    const updatePromise = cfgUpdater.query(
      "UPDATE event_rounds SET duration_minutes = 60 WHERE event_id = $1 AND round_id = 'screen'",
      [eventId]
    );
    await waitForPidBlockedOnLock(updaterPid);

    await cfgHolder.query("COMMIT");
    await updatePromise;
    assert.equal(
      (await pool.query("SELECT duration_minutes FROM event_rounds WHERE event_id = $1 AND round_id = 'screen'", [eventId])).rows[0].duration_minutes,
      60
    );

    await cfgHolder.query("BEGIN");
    await cfgHolder.query("SELECT id FROM event_working_hours WHERE event_id = $1 FOR SHARE", [eventId]);
    const deletePromise = cfgUpdater.query(
      "DELETE FROM event_working_hours WHERE id = $1 AND event_id = $2",
      [workingHourId, eventId]
    );
    await waitForPidBlockedOnLock(updaterPid);
    await cfgHolder.query("COMMIT");
    await deletePromise;
  } finally {
    cfgHolder.release();
    cfgUpdater.release();
  }
});

test("Phase 3 PG: migration 005 immutability triggers, exclusions, and FK ON DELETE rules (rolled back cleanly)", async (t) => {
  const reason = skipReason();
  if (reason) {
    t.skip(reason);
    return;
  }

  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");

    const dateResult = await client.query(
      `SELECT (CURRENT_DATE + 7)::date::text AS event_date,
              upper(to_char(CURRENT_DATE + 7, 'FMDay')) AS day_of_week`
    );
    const { event_date: eventDate, day_of_week: dayOfWeek } = dateResult.rows[0];

    const coord = (
      await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ('PG 005 coord', $1, 'test-only-hash', 'coordinator') RETURNING id`,
        [`p3-005-coord-${crypto.randomUUID()}@example.invalid`]
      )
    ).rows[0].id;
    const cand = (
      await client.query(
        `INSERT INTO users (name, email, password_hash, role)
         VALUES ('PG 005 cand', $1, 'test-only-hash', 'candidate') RETURNING id`,
        [`p3-005-cand-${crypto.randomUUID()}@example.invalid`]
      )
    ).rows[0].id;
    const interviewer = (
      await client.query(
        `INSERT INTO users (name, email, password_hash, role, skill_tags)
         VALUES ('PG 005 int', $1, 'test-only-hash', 'interviewer', ARRAY['JavaScript']) RETURNING id`,
        [`p3-005-int-${crypto.randomUUID()}@example.invalid`]
      )
    ).rows[0].id;
    const eventId = (
      await client.query(
        `INSERT INTO events (coordinator_id, name, time_zone, start_date, end_date)
         VALUES ($1, $2, 'UTC', $3, $3) RETURNING id`,
        [coord, `p3-005-ev-${crypto.randomUUID()}`, eventDate]
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO event_working_hours (event_id, day_of_week, start_time, end_time)
       VALUES ($1, $2, '09:00', '12:00')`,
      [eventId, dayOfWeek]
    );
    await client.query(
      `INSERT INTO event_rounds (event_id, round_id, round_order, duration_minutes, required_skills)
       VALUES ($1, 'screen', 1, 30, ARRAY['JavaScript']),
              ($1, 'overlap-r', 2, 30, ARRAY['JavaScript'])`,
      [eventId]
    );
    await client.query(
      "INSERT INTO event_candidates (event_id, candidate_id) VALUES ($1, $2)",
      [eventId, cand]
    );
    const slotId = (
      await client.query(
        `INSERT INTO interviewer_availability (interviewer_id, start_time, end_time)
         VALUES ($1, $2::timestamptz, $3::timestamptz) RETURNING id`,
        [interviewer, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`]
      )
    ).rows[0].id;

    const draftId = (
      await client.query(
        `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
         VALUES ($1, $2, 'draft', 'success', 'draft-005', 1) RETURNING id`,
        [eventId, coord]
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO schedule_assignments
         (schedule_id, event_id, round_id, candidate_id, interviewer_id, availability_id, start_time, end_time)
       VALUES ($1, $2, 'screen', $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
      [draftId, eventId, cand, interviewer, slotId, `${eventDate} 09:00:00+00`, `${eventDate} 09:30:00+00`]
    );

    // 1. Overlapping assignment in same draft rejected (23P01).
    await expectRejectionWithSavepoint(
      client,
      "sp_overlap",
      () =>
        client.query(
          `INSERT INTO schedule_assignments
             (schedule_id, event_id, round_id, candidate_id, interviewer_id, availability_id, start_time, end_time)
           VALUES ($1, $2, 'overlap-r', $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
          [draftId, eventId, cand, interviewer, slotId, `${eventDate} 09:15:00+00`, `${eventDate} 09:45:00+00`]
        ),
      (err) => err.code === "23P01"
    );

    // 2. events ON DELETE RESTRICT prevents deleting event with a draft schedule (23001).
    await expectRejectionWithSavepoint(
      client,
      "sp_event_restrict",
      () => client.query("DELETE FROM events WHERE id = $1", [eventId]),
      (err) => err.code === "23001"
    );

    // 3. Deleting an availability window referenced only by a draft sets availability_id = NULL.
    await client.query("DELETE FROM interviewer_availability WHERE id = $1", [slotId]);
    assert.equal(
      (await client.query("SELECT availability_id FROM schedule_assignments WHERE schedule_id = $1", [draftId])).rows[0].availability_id,
      null
    );

    // 4. Re-create slot, insert booking linked via source_schedule_id, and transition draft -> published.
    const newSlotId = (
      await client.query(
        `INSERT INTO interviewer_availability (interviewer_id, start_time, end_time)
         VALUES ($1, $2::timestamptz, $3::timestamptz) RETURNING id`,
        [interviewer, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`]
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO interview_bookings
         (availability_id, interviewer_id, candidate_id, start_time, end_time, event_id, round_id, status, source_schedule_id)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, 'screen', 'confirmed', $7)`,
      [newSlotId, interviewer, cand, `${eventDate} 09:00:00+00`, `${eventDate} 09:30:00+00`, eventId, draftId]
    );
    await client.query(
      `UPDATE schedules SET status = 'published', published_at = clock_timestamp(), published_by = $2
       WHERE id = $1`,
      [draftId, coord]
    );

    // 5. Published schedule immutability & delete protection (23514).
    await expectRejectionWithSavepoint(
      client,
      "sp_revert_published",
      () => client.query("UPDATE schedules SET status = 'draft', published_at = NULL, published_by = NULL WHERE id = $1", [draftId]),
      (err) => err.code === "23514"
    );
    await expectRejectionWithSavepoint(
      client,
      "sp_tamper_message",
      () => client.query("UPDATE schedules SET message = 'tampered' WHERE id = $1", [draftId]),
      (err) => err.code === "23514"
    );
    await expectRejectionWithSavepoint(
      client,
      "sp_delete_published",
      () => client.query("DELETE FROM schedules WHERE id = $1", [draftId]),
      (err) => err.code === "23514"
    );
    await expectRejectionWithSavepoint(
      client,
      "sp_insert_child_published",
      () =>
        client.query(
          `INSERT INTO schedule_unscheduled (schedule_id, event_id, candidate_id, round_id, reason_code, message)
           VALUES ($1, $2, $3, 'screen', 'NO_AVAILABILITY', 'tampered')`,
          [draftId, eventId, cand]
        ),
      (err) => err.code === "23514"
    );
    await expectRejectionWithSavepoint(
      client,
      "sp_delete_child_published",
      () => client.query("DELETE FROM schedule_assignments WHERE schedule_id = $1", [draftId]),
      (err) => err.code === "23514"
    );

    // 6. Availability referenced by confirmed booking cannot be deleted (23001 restrict_violation).
    await expectRejectionWithSavepoint(
      client,
      "sp_avail_restrict",
      () => client.query("DELETE FROM interviewer_availability WHERE id = $1", [newSlotId]),
      (err) => err.code === "23001"
    );

    // 7. source_schedule_id CHECK rejects non-null source_schedule_id with null round_id (23514).
    await expectRejectionWithSavepoint(
      client,
      "sp_source_check",
      () =>
        client.query(
          `INSERT INTO interview_bookings
             (availability_id, interviewer_id, candidate_id, start_time, end_time, event_id, round_id, status, source_schedule_id)
           VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, NULL, 'confirmed', $7)`,
          [newSlotId, interviewer, cand, `${eventDate} 10:00:00+00`, `${eventDate} 10:30:00+00`, eventId, draftId]
        ),
      (err) => err.code === "23514"
    );

    // 8. Discarded schedule delete protection (23514) & unreferenced draft cascade delete.
    const discId = (
      await client.query(
        `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
         VALUES ($1, $2, 'draft', 'unschedulable', 'to-discard', 2) RETURNING id`,
        [eventId, coord]
      )
    ).rows[0].id;
    await client.query("UPDATE schedules SET status = 'discarded' WHERE id = $1", [discId]);
    await expectRejectionWithSavepoint(
      client,
      "sp_delete_discarded",
      () => client.query("DELETE FROM schedules WHERE id = $1", [discId]),
      (err) => err.code === "23514"
    );

    const tempDraftId = (
      await client.query(
        `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
         VALUES ($1, $2, 'draft', 'unschedulable', 'temp', 3) RETURNING id`,
        [eventId, coord]
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO schedule_unscheduled (schedule_id, event_id, candidate_id, round_id, reason_code, message)
       VALUES ($1, $2, $3, 'screen', 'NO_AVAILABILITY', 'temp')`,
      [tempDraftId, eventId, cand]
    );
    await client.query("DELETE FROM schedules WHERE id = $1", [tempDraftId]);
    assert.equal(
      (await client.query("SELECT count(*)::int AS c FROM schedule_unscheduled WHERE schedule_id = $1", [tempDraftId])).rows[0].c,
      0
    );
  } finally {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    } finally {
      client.release(releaseError);
    }
  }
});

test("Phase 3 PG (opt-in immutable rows): concurrent HTTP publish, retry, discard, and publish/discard race", async (t) => {
  const reason = skipReason();
  if (reason) {
    t.skip(reason);
    return;
  }
  if (!allowImmutableRows) {
    t.skip(
      "Set TRIALKEEPER_PG_TEST_ALLOW_IMMUTABLE_ROWS=1 to run committed HTTP publish/discard races (retains immutable migration 005 rows)."
    );
    return;
  }

  const coordinator = await createUser("coordinator", "immutable-coord", [], { retained: true });
  const candOne = await createUser("candidate", "immutable-cand-1", [], { retained: true });
  const candTwo = await createUser("candidate", "immutable-cand-2", [], { retained: true });
  const interviewer = await createUser("interviewer", "immutable-int-1", ["JavaScript"], { retained: true });

  const { eventId, eventDate } = await createEventFixture({
    coordinatorId: coordinator,
    dayOffset: 8,
    retained: true,
  });
  await enrollWithAvailability(eventId, candOne, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`);
  await enrollWithAvailability(eventId, candTwo, `${eventDate} 09:00:00+00`, `${eventDate} 12:00:00+00`);
  const slotId = await createInterviewerSlot(
    interviewer,
    `${eventDate} 09:00:00+00`,
    `${eventDate} 12:00:00+00`,
    { retained: true }
  );

  const draftId = (
    await pool.query(
      `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
       VALUES ($1, $2, 'draft', 'success', 'http-publish', 1) RETURNING id`,
      [eventId, coordinator]
    )
  ).rows[0].id;
  await pool.query(
    `INSERT INTO schedule_assignments
       (schedule_id, event_id, round_id, candidate_id, interviewer_id, availability_id, start_time, end_time)
     VALUES
       ($1, $2, 'screen', $3, $4, $5, $6::timestamptz, $7::timestamptz),
       ($1, $2, 'screen', $8, $4, $5, $7::timestamptz, $9::timestamptz)`,
    [
      draftId, eventId, candOne, interviewer, slotId,
      `${eventDate} 09:00:00+00`, `${eventDate} 09:30:00+00`,
      candTwo, `${eventDate} 10:00:00+00`,
    ]
  );

  const raceFixture = await createEventFixture({
    coordinatorId: coordinator,
    dayOffset: 9,
    retained: true,
  });
  await enrollWithAvailability(raceFixture.eventId, candOne, `${raceFixture.eventDate} 09:00:00+00`, `${raceFixture.eventDate} 12:00:00+00`);
  const raceSlotId = await createInterviewerSlot(
    interviewer,
    `${raceFixture.eventDate} 09:00:00+00`,
    `${raceFixture.eventDate} 12:00:00+00`,
    { retained: true }
  );
  const raceDraftId = (
    await pool.query(
      `INSERT INTO schedules (event_id, created_by, status, solver_status, message, version)
       VALUES ($1, $2, 'draft', 'success', 'http-race', 1) RETURNING id`,
      [raceFixture.eventId, coordinator]
    )
  ).rows[0].id;
  await pool.query(
    `INSERT INTO schedule_assignments
       (schedule_id, event_id, round_id, candidate_id, interviewer_id, availability_id, start_time, end_time)
     VALUES ($1, $2, 'screen', $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
    [
      raceDraftId, raceFixture.eventId, candOne, interviewer, raceSlotId,
      `${raceFixture.eventDate} 09:00:00+00`, `${raceFixture.eventDate} 09:30:00+00`,
    ]
  );

  retainedImmutableFixtures.push({
    userIds: [coordinator, candOne, candTwo, interviewer],
    eventIds: [eventId, raceFixture.eventId],
    scheduleIds: [String(draftId), String(raceDraftId)],
    availabilityIds: [slotId, raceSlotId],
  });

  // Concurrent publish attempts: exactly one 200 and one 409, zero duplicate bookings.
  const [p1, p2] = await Promise.all([
    request("POST", `/api/schedules/${draftId}/publish`, { token: tokenFor(coordinator) }),
    request("POST", `/api/schedules/${draftId}/publish`, { token: tokenFor(coordinator) }),
  ]);
  assert.deepEqual([p1.status, p2.status].sort((a, b) => a - b), [200, 409]);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS c FROM interview_bookings WHERE source_schedule_id = $1", [draftId])).rows[0].c,
    2
  );

  const retry = await request("POST", `/api/schedules/${draftId}/publish`, {
    token: tokenFor(coordinator),
  });
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).error.code, "SCHEDULE_ALREADY_PUBLISHED");

  assert.equal(
    (await request("DELETE", `/api/schedules/${draftId}`, { token: tokenFor(coordinator) })).status,
    409
  );

  // Publish vs discard race on second isolated fixture.
  const [rp, rd] = await Promise.all([
    request("POST", `/api/schedules/${raceDraftId}/publish`, { token: tokenFor(coordinator) }),
    request("DELETE", `/api/schedules/${raceDraftId}`, { token: tokenFor(coordinator) }),
  ]);
  assert.deepEqual([rp.status, rd.status].sort((a, b) => a - b), [200, 409]);
  const finalStatus = (await pool.query("SELECT status FROM schedules WHERE id = $1", [raceDraftId])).rows[0].status;
  const bookingCount = (await pool.query("SELECT count(*)::int AS c FROM interview_bookings WHERE source_schedule_id = $1", [raceDraftId])).rows[0].c;
  if (finalStatus === "published") {
    assert.equal(bookingCount, 1);
  } else {
    assert.equal(finalStatus, "discarded");
    assert.equal(bookingCount, 0);
  }
});
