const pool = require("../config/db");
const { isValidPositiveBigInt, isValidTimestamp } = require("../utils/validators");
const {
  getWorkingHourIntervals,
  hasAllRequiredSkills,
  toMillis,
} = require("../utils/intervals");
const { createNotification } = require("../services/notificationService");

// Separate advisory-lock namespaces acquired strictly in order:
// candidate (1414677314) -> interviewer (1414677315) -> availability row FOR UPDATE
const CANDIDATE_LOCK_NAMESPACE = 1414677314;
const INTERVIEWER_LOCK_NAMESPACE = 1414677315;

const ALLOWED_STATUS_FILTERS = new Set(["confirmed", "cancelled", "all"]);
const HOLD_ALLOWED_FIELDS = new Set([
  "availabilityId",
  "startTime",
  "endTime",
  "eventId",
  "roundId",
]);
const CONFIRM_ALLOWED_FIELDS = new Set([
  "holdId",
  "availabilityId",
  "startTime",
  "endTime",
]);

const rollback = async (client) => {
  try {
    await client.query("ROLLBACK");
    return undefined;
  } catch (error) {
    console.error("Booking transaction rollback error:", error.code || "database error");
    return error;
  }
};

const acquireResourceLocks = async (client, candidateId, interviewerId) => {
  await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2::text))", [
    CANDIDATE_LOCK_NAMESPACE,
    String(candidateId),
  ]);
  await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2::text))", [
    INTERVIEWER_LOCK_NAMESPACE,
    String(interviewerId),
  ]);
};

const mapHold = (row) => ({
  id: row.id !== undefined && row.id !== null ? String(row.id) : undefined,
  availabilityId: String(row.availability_id),
  interviewerId: row.interviewer_id,
  candidateId: row.candidate_id,
  startTime: row.start_time,
  endTime: row.end_time,
  eventId: row.event_id !== undefined && row.event_id !== null ? String(row.event_id) : null,
  roundId: row.round_id ?? null,
  roomId: row.room_id !== undefined && row.room_id !== null ? String(row.room_id) : null,
  roomName: row.room_name ?? null,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

const mapBooking = (row) => ({
  id: String(row.id),
  availabilityId: String(row.availability_id),
  interviewerId: row.interviewer_id,
  candidateId: row.candidate_id,
  startTime: row.start_time,
  endTime: row.end_time,
  eventId: row.event_id !== undefined && row.event_id !== null ? String(row.event_id) : null,
  roundId: row.round_id ?? null,
  roomId: row.room_id !== undefined && row.room_id !== null ? String(row.room_id) : null,
  roomName: row.room_name ?? null,
  status: row.status || "confirmed",
  cancelledAt: row.cancelled_at ?? null,
  createdAt: row.created_at,
});

const parseOptionalEventRound = (body) => {
  const hasEventId = Object.hasOwn(body, "eventId") && body.eventId !== undefined && body.eventId !== null;
  const hasRoundId = Object.hasOwn(body, "roundId") && body.roundId !== undefined && body.roundId !== null;

  if (hasRoundId && !hasEventId) {
    return { error: "roundId requires eventId." };
  }

  let eventId = null;
  let roundId = null;

  if (hasEventId) {
    const rawEventId = typeof body.eventId === "number" && Number.isSafeInteger(body.eventId)
      ? String(body.eventId)
      : body.eventId;
    if (!isValidPositiveBigInt(rawEventId)) {
      return { error: "Provide a valid eventId." };
    }
    eventId = rawEventId;
  }

  if (hasRoundId) {
    if (
      typeof body.roundId !== "string" ||
      !body.roundId.trim() ||
      body.roundId.trim().length > 100
    ) {
      return { error: "Provide a valid roundId." };
    }
    roundId = body.roundId.trim();
  }

  return { eventId, roundId };
};

const parseOptionalInterval = (body) => {
  const hasStart = Object.hasOwn(body, "startTime") && body.startTime !== undefined && body.startTime !== null;
  const hasEnd = Object.hasOwn(body, "endTime") && body.endTime !== undefined && body.endTime !== null;

  if (hasStart !== hasEnd) {
    return { error: "Provide both startTime and endTime, or omit both." };
  }
  if (!hasStart) {
    return { startTime: null, endTime: null };
  }
  if (!isValidTimestamp(body.startTime) || !isValidTimestamp(body.endTime)) {
    return { error: "startTime and endTime must be valid ISO 8601 timestamps with a timezone." };
  }
  if (Date.parse(body.endTime) <= Date.parse(body.startTime)) {
    return { error: "endTime must be later than startTime." };
  }
  return { startTime: body.startTime, endTime: body.endTime };
};

const validateEventAndRound = async (
  client,
  eventId,
  roundId,
  candidateId,
  interviewerId,
  startMs,
  endMs
) => {
  const eventResult = await client.query(
    `SELECT e.id, e.time_zone,
            e.start_date::text AS start_date,
            e.end_date::text AS end_date
     FROM events e
     JOIN event_candidates ec ON ec.event_id = e.id
     WHERE e.id = $1
       AND ec.candidate_id = $2
       AND e.is_active = TRUE`,
    [eventId, candidateId]
  );

  if (eventResult.rows.length === 0) {
    return { status: 404, message: "Event not found." };
  }

  const eventRow = eventResult.rows[0];
  const hoursResult = await client.query(
    `SELECT day_of_week, start_time::text AS start_time, end_time::text AS end_time
     FROM event_working_hours
     WHERE event_id = $1`,
    [eventId]
  );
  const workingHourIntervals = getWorkingHourIntervals(
    eventRow.start_date,
    eventRow.end_date,
    eventRow.time_zone,
    hoursResult.rows
  );
  const fitsWorkingHours = workingHourIntervals.some(
    (wh) => startMs >= toMillis(wh.startTime) && endMs <= toMillis(wh.endTime)
  );
  if (!fitsWorkingHours) {
    return {
      status: 400,
      message: "Requested time must be within the event's working hours.",
    };
  }

  if (roundId !== null) {
    const roundResult = await client.query(
      `SELECT duration_minutes, required_skills
       FROM event_rounds
       WHERE event_id = $1 AND round_id = $2`,
      [eventId, roundId]
    );
    if (roundResult.rows.length === 0) {
      return { status: 404, message: "Interview round not found." };
    }
    const expectedMs = Number(roundResult.rows[0].duration_minutes) * 60 * 1000;
    if (endMs - startMs !== expectedMs) {
      return {
        status: 400,
        message: "Requested interval duration must match the round duration.",
      };
    }

    const requiredSkills = Array.isArray(roundResult.rows[0].required_skills)
      ? roundResult.rows[0].required_skills
      : [];
    if (requiredSkills.length > 0) {
      const interviewerResult = await client.query(
        `SELECT skill_tags
         FROM users
         WHERE id = $1`,
        [interviewerId]
      );
      const interviewerSkills = interviewerResult.rows[0]?.skill_tags || [];
      if (!hasAllRequiredSkills(interviewerSkills, requiredSkills)) {
        return {
          status: 400,
          message: "The interviewer does not have all required skills for this round.",
        };
      }
    }
  }

  return null;
};

const parseStatusFilter = (rawStatus) => {
  if (rawStatus === undefined) {
    return "confirmed";
  }
  if (typeof rawStatus !== "string" || !ALLOWED_STATUS_FILTERS.has(rawStatus)) {
    return null;
  }
  return rawStatus;
};

const isContainedInWindow = (startMs, endMs, windowStart, windowEnd) => {
  const wStart = windowStart instanceof Date ? windowStart.getTime() : Date.parse(windowStart);
  const wEnd = windowEnd instanceof Date ? windowEnd.getTime() : Date.parse(windowEnd);
  return startMs >= wStart && endMs <= wEnd;
};

const asIso = (value) =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

const createHold = async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ message: "Provide a valid availabilityId." });
  }

  const fields = Object.keys(body);
  if (
    fields.length === 0 ||
    fields.some((field) => !HOLD_ALLOWED_FIELDS.has(field)) ||
    !isValidPositiveBigInt(body.availabilityId)
  ) {
    return res.status(400).json({ message: "Provide a valid availabilityId." });
  }

  const intervalParsed = parseOptionalInterval(body);
  if (intervalParsed.error) {
    return res.status(400).json({ message: intervalParsed.error });
  }

  const eventRoundParsed = parseOptionalEventRound(body);
  if (eventRoundParsed.error) {
    return res.status(400).json({ message: eventRoundParsed.error });
  }

  const { availabilityId } = body;
  const { eventId, roundId } = eventRoundParsed;

  let client;
  let clientError;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    // 1. Unlocked lookup to learn interviewer_id so advisory locks always follow
    //    the global total order: candidate -> interviewer -> availability row.
    const slotPeekResult = await client.query(
      `SELECT id, interviewer_id
       FROM interviewer_availability
       WHERE id = $1`,
      [availabilityId]
    );

    if (slotPeekResult.rows.length === 0) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(404).json({ message: "Availability slot not found." });
    }

    const peekInterviewerId = slotPeekResult.rows[0].interviewer_id;
    await acquireResourceLocks(client, req.user.userId, peekInterviewerId);

    // 2. Lock availability row FOR UPDATE after advisory locks.
    //    Fetch ::text timestamps to preserve PostgreSQL microsecond precision
    //    for the full-window default path (JS Date truncates to milliseconds).
    const slotResult = await client.query(
      `SELECT id, interviewer_id, start_time, end_time,
              start_time::text AS start_time_exact,
              end_time::text AS end_time_exact,
              clock_timestamp() AS db_now
       FROM interviewer_availability
       WHERE id = $1
       FOR UPDATE`,
      [availabilityId]
    );

    if (slotResult.rows.length === 0) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(404).json({ message: "Availability slot not found." });
    }

    const slot = slotResult.rows[0];
    const isDefaultFullWindow = intervalParsed.startTime === null;
    const startTime = intervalParsed.startTime || slot.start_time_exact || asIso(slot.start_time);
    const endTime = intervalParsed.endTime || slot.end_time_exact || asIso(slot.end_time);
    const startMs = isDefaultFullWindow ? toMillis(slot.start_time) : Date.parse(startTime);
    const endMs = isDefaultFullWindow ? toMillis(slot.end_time) : Date.parse(endTime);
    const dbNowMs = toMillis(slot.db_now);

    if (!isDefaultFullWindow && !isContainedInWindow(startMs, endMs, slot.start_time, slot.end_time)) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(400).json({
        message: "Requested time interval must fit within the availability window.",
      });
    }

    if (startMs <= dbNowMs) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: "Past availability slots cannot be held.",
      });
    }

    if (eventId !== null) {
      const eventErr = await validateEventAndRound(
        client,
        eventId,
        roundId,
        req.user.userId,
        slot.interviewer_id,
        startMs,
        endMs
      );
      if (eventErr) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(eventErr.status).json({ message: eventErr.message });
      }
    }

    // 3. Purge expired holds overlapping the candidate or interviewer resource.
    await client.query(
      `DELETE FROM availability_holds
       WHERE expires_at <= clock_timestamp()
         AND (interviewer_id = $1 OR candidate_id = $2)
         AND tstzrange(start_time, end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')`,
      [slot.interviewer_id, req.user.userId, startTime, endTime]
    );

    // 4. Duplicate round booking check (when event- & round-linked).
    if (eventId !== null && roundId !== null) {
      const duplicateRoundResult = await client.query(
        `SELECT id
         FROM interview_bookings
         WHERE event_id = $1
           AND candidate_id = $2
           AND round_id = $3
           AND status = 'confirmed'`,
        [eventId, req.user.userId, roundId]
      );
      if (duplicateRoundResult.rows.length > 0) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(409).json({
          message: "You already have a confirmed booking for this event round.",
        });
      }
    }

    // 5. Check overlapping confirmed bookings for interviewer and candidate.
    const bookingConflictResult = await client.query(
      `SELECT id, interviewer_id, candidate_id
       FROM interview_bookings
       WHERE status = 'confirmed'
         AND (interviewer_id = $1 OR candidate_id = $2)
         AND tstzrange(start_time, end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')`,
      [slot.interviewer_id, req.user.userId, startTime, endTime]
    );

    if (bookingConflictResult.rows.length > 0) {
      const isCandidateConflict = bookingConflictResult.rows.some(
        (row) => String(row.candidate_id) === String(req.user.userId)
      );
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: isCandidateConflict
          ? "This time overlaps an existing booking of yours."
          : "This availability slot is already booked.",
      });
    }

    // 6. Check overlapping active holds for interviewer and candidate.
    const existingHoldResult = await client.query(
      `SELECT h.id, h.availability_id, h.interviewer_id, h.candidate_id,
              h.start_time, h.end_time, h.event_id, h.round_id, h.room_id,
              r.name AS room_name, h.expires_at, h.created_at
       FROM availability_holds h
       LEFT JOIN rooms r ON r.id = h.room_id
       WHERE h.expires_at > clock_timestamp()
         AND (h.interviewer_id = $1 OR h.candidate_id = $2)
         AND tstzrange(h.start_time, h.end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       FOR UPDATE OF h`,
      [slot.interviewer_id, req.user.userId, startTime, endTime]
    );

    if (existingHoldResult.rows.length > 0) {
      const exactOwnHold = existingHoldResult.rows.find(
        (row) =>
          String(row.availability_id) === String(availabilityId) &&
          String(row.candidate_id) === String(req.user.userId) &&
          toMillis(row.start_time) === startMs &&
          toMillis(row.end_time) === endMs
      );

      if (exactOwnHold) {
        const holdEventId =
          exactOwnHold.event_id !== undefined && exactOwnHold.event_id !== null
            ? String(exactOwnHold.event_id)
            : null;
        const holdRoundId = exactOwnHold.round_id ?? null;

        if (holdEventId !== eventId || holdRoundId !== roundId) {
          clientError = await rollback(client);
          transactionStarted = false;
          return res.status(409).json({
            message: "You already have an active hold for this time with a different event or round.",
          });
        }

        await client.query("COMMIT");
        transactionStarted = false;
        return res.status(200).json({
          message: "Availability slot is already held by you.",
          hold: mapHold(exactOwnHold),
        });
      }

      const isOwnConflict = existingHoldResult.rows.some(
        (row) => String(row.candidate_id) === String(req.user.userId)
      );
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: isOwnConflict
          ? "You already have an active hold overlapping this time."
          : "This availability slot is held by another candidate.",
      });
    }

    // 7. Assign a free room if any rooms exist in the system.
    let assignedRoomId = null;
    let assignedRoomName = null;
    const roomsResult = await client.query(
      `SELECT id, name
       FROM rooms
       ORDER BY id ASC
       FOR UPDATE`
    );

    if (roomsResult.rows.length > 0) {
      const freeRoomResult = await client.query(
        `SELECT r.id, r.name
         FROM rooms r
         WHERE NOT EXISTS (
           SELECT 1
           FROM interview_bookings b
           WHERE b.room_id = r.id
             AND b.status = 'confirmed'
             AND tstzrange(b.start_time, b.end_time, '[)') && tstzrange($1::timestamptz, $2::timestamptz, '[)')
         )
           AND NOT EXISTS (
             SELECT 1
             FROM availability_holds h
             WHERE h.room_id = r.id
               AND h.expires_at > clock_timestamp()
               AND tstzrange(h.start_time, h.end_time, '[)') && tstzrange($1::timestamptz, $2::timestamptz, '[)')
           )
         ORDER BY r.id ASC
         LIMIT 1`,
        [startTime, endTime]
      );
      if (freeRoomResult.rows.length === 0) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(409).json({
          message: "No room is free at this time.",
        });
      }
      assignedRoomId = freeRoomResult.rows[0].id;
      assignedRoomName = freeRoomResult.rows[0].name;
    }

    const holdResult = await client.query(
      `WITH hold_clock AS (
         SELECT clock_timestamp() AS created_at
       )
       INSERT INTO availability_holds
         (availability_id, interviewer_id, candidate_id, start_time, end_time,
          event_id, round_id, room_id, expires_at, created_at)
       SELECT $1, $2, $3, $4::timestamptz, $5::timestamptz,
              $6, $7, $8, hold_clock.created_at + INTERVAL '5 minutes',
              hold_clock.created_at
       FROM hold_clock
       RETURNING id, availability_id, interviewer_id, candidate_id,
                 start_time, end_time, event_id, round_id, room_id, expires_at, created_at`,
      [
        availabilityId,
        slot.interviewer_id,
        req.user.userId,
        startTime,
        endTime,
        eventId,
        roundId,
        assignedRoomId,
      ]
    );

    await client.query("COMMIT");
    transactionStarted = false;

    return res.status(201).json({
      message: "Availability slot held for five minutes.",
      hold: mapHold({
        ...holdResult.rows[0],
        room_name: assignedRoomName,
      }),
    });
  } catch (error) {
    if (transactionStarted) {
      clientError = await rollback(client);
    }

    if (error.code === "23505" || error.code === "23P01") {
      return res.status(409).json({
        message: "This availability slot is no longer available.",
      });
    }
    if (error.code === "23514") {
      return res.status(400).json({
        message: "Requested time interval violates availability constraints.",
      });
    }

    console.error("Availability hold error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not hold availability due to a server error.",
    });
  } finally {
    if (client) {
      client.release(clientError);
    }
  }
};

const confirmBooking = async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ message: "Provide a valid availabilityId or holdId." });
  }

  const fields = Object.keys(body);
  if (fields.length === 0 || fields.some((field) => !CONFIRM_ALLOWED_FIELDS.has(field))) {
    return res.status(400).json({ message: "Provide a valid availabilityId or holdId." });
  }

  const hasHoldId = Object.hasOwn(body, "holdId") && body.holdId !== undefined && body.holdId !== null;
  const hasAvailabilityId =
    Object.hasOwn(body, "availabilityId") &&
    body.availabilityId !== undefined &&
    body.availabilityId !== null;

  if ((hasHoldId && !isValidPositiveBigInt(body.holdId)) || (!hasHoldId && !isValidPositiveBigInt(body.availabilityId))) {
    return res.status(400).json({ message: "Provide a valid availabilityId or holdId." });
  }

  const intervalParsed = parseOptionalInterval(body);
  if (intervalParsed.error) {
    return res.status(400).json({ message: intervalParsed.error });
  }

  let client;
  let clientError;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    // 1. Unlocked peek to locate target availability_id and interviewer_id for
    //    deadlock-free lock ordering: candidate -> interviewer -> availability row.
    let targetHoldId = hasHoldId ? body.holdId : null;
    let targetAvailabilityId = hasAvailabilityId ? body.availabilityId : null;
    let targetInterviewerId = null;

    if (targetHoldId) {
      const holdPeek = await client.query(
        `SELECT id, availability_id, interviewer_id, start_time, end_time
         FROM availability_holds
         WHERE id = $1`,
        [targetHoldId]
      );
      if (holdPeek.rows.length === 0) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(409).json({
          message: "No active hold exists for this availability slot.",
        });
      }
      if (
        hasAvailabilityId &&
        String(holdPeek.rows[0].availability_id) !== String(body.availabilityId)
      ) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(400).json({
          message: "holdId does not match the provided availabilityId.",
        });
      }
      if (
        intervalParsed.startTime !== null &&
        (toMillis(holdPeek.rows[0].start_time) !== Date.parse(intervalParsed.startTime) ||
          toMillis(holdPeek.rows[0].end_time) !== Date.parse(intervalParsed.endTime))
      ) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(400).json({
          message: "holdId does not match the provided startTime and endTime.",
        });
      }
      targetAvailabilityId = String(holdPeek.rows[0].availability_id);
      targetInterviewerId = holdPeek.rows[0].interviewer_id;
    } else {
      const slotPeek = await client.query(
        `SELECT id, interviewer_id
         FROM interviewer_availability
         WHERE id = $1`,
        [targetAvailabilityId]
      );
      if (slotPeek.rows.length === 0) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(404).json({ message: "Availability slot not found." });
      }
      targetInterviewerId = slotPeek.rows[0].interviewer_id;
    }

    await acquireResourceLocks(client, req.user.userId, targetInterviewerId);

    // 2. Lock availability row FOR UPDATE.
    const slotResult = await client.query(
      `SELECT id, interviewer_id, start_time, end_time, clock_timestamp() AS db_now
       FROM interviewer_availability
       WHERE id = $1
       FOR UPDATE`,
      [targetAvailabilityId]
    );

    if (slotResult.rows.length === 0) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(404).json({ message: "Availability slot not found." });
    }

    const slot = slotResult.rows[0];
    const dbNowMs = toMillis(slot.db_now);

    // 3. Locate and lock the hold row.
    let holdResult;
    if (targetHoldId) {
      holdResult = await client.query(
        `SELECT id, availability_id, interviewer_id, candidate_id,
                start_time, end_time, event_id, round_id, expires_at,
                expires_at > clock_timestamp() AS is_active
         FROM availability_holds
         WHERE id = $1
         FOR UPDATE`,
        [targetHoldId]
      );
    } else if (intervalParsed.startTime !== null) {
      holdResult = await client.query(
        `SELECT id, availability_id, interviewer_id, candidate_id,
                start_time, end_time, event_id, round_id, expires_at,
                expires_at > clock_timestamp() AS is_active
         FROM availability_holds
         WHERE availability_id = $1
           AND start_time = $2::timestamptz
           AND end_time = $3::timestamptz
         FOR UPDATE`,
        [targetAvailabilityId, intervalParsed.startTime, intervalParsed.endTime]
      );
    } else {
      holdResult = await client.query(
        `SELECT id, availability_id, interviewer_id, candidate_id,
                start_time, end_time, event_id, round_id, expires_at,
                expires_at > clock_timestamp() AS is_active
         FROM availability_holds
         WHERE availability_id = $1
         FOR UPDATE`,
        [targetAvailabilityId]
      );
    }

    if (holdResult.rows.length === 0) {
      const existingFullBooking = await client.query(
        `SELECT id
         FROM interview_bookings
         WHERE availability_id = $1
           AND status = 'confirmed'`,
        [targetAvailabilityId]
      );
      clientError = await rollback(client);
      transactionStarted = false;
      if (existingFullBooking.rows.length > 0 && !targetHoldId && intervalParsed.startTime === null) {
        return res.status(409).json({
          message: "This availability slot is already booked.",
        });
      }
      return res.status(409).json({
        message: "No active hold exists for this availability slot.",
      });
    }

    if (holdResult.rows.length > 1) {
      const activeHolds = holdResult.rows.filter((row) => row.is_active);
      if (activeHolds.length === 1) {
        holdResult.rows = activeHolds;
      } else if (activeHolds.length === 0) {
        const ownExpired = holdResult.rows.find(
          (row) => String(row.candidate_id) === String(req.user.userId)
        );
        if (ownExpired) {
          holdResult.rows = [ownExpired];
        } else {
          clientError = await rollback(client);
          transactionStarted = false;
          return res.status(409).json({
            message: "No active hold exists for this availability slot.",
          });
        }
      } else {
        const ownActiveHolds = activeHolds.filter(
          (row) => String(row.candidate_id) === String(req.user.userId)
        );
        if (ownActiveHolds.length !== 1) {
          clientError = await rollback(client);
          transactionStarted = false;
          return res.status(409).json({
            message: "Multiple holds exist for this availability window; provide holdId or startTime and endTime.",
          });
        }
        holdResult.rows = ownActiveHolds;
      }
    }

    const hold = holdResult.rows[0];

    if (!hold.is_active) {
      await client.query(
        `DELETE FROM availability_holds
         WHERE id = $1
           AND expires_at <= clock_timestamp()`,
        [hold.id]
      );
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(410).json({
        message: "The availability hold has expired.",
      });
    }

    if (String(hold.candidate_id) !== String(req.user.userId)) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: "This availability slot is held by another candidate.",
      });
    }

    const holdStartMs = toMillis(hold.start_time);
    const holdEndMs = toMillis(hold.end_time);
    if (holdStartMs <= dbNowMs) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: "Past availability slots cannot be booked.",
      });
    }

    // Revalidate event active status, candidate enrollment, and round validity
    // inside the confirmation transaction in case state changed after hold creation.
    if (hold.event_id !== null && hold.event_id !== undefined) {
      const revalError = await validateEventAndRound(
        client,
        String(hold.event_id),
        hold.round_id ?? null,
        req.user.userId,
        hold.interviewer_id,
        holdStartMs,
        holdEndMs
      );
      if (revalError) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(409).json({
          message: `Hold can no longer be confirmed: ${revalError.message}`,
        });
      }
    }

    // 4. Verify no overlapping confirmed booking exists for interviewer or candidate.
    const conflictResult = await client.query(
      `SELECT id, interviewer_id, candidate_id
       FROM interview_bookings
       WHERE status = 'confirmed'
         AND (interviewer_id = $1 OR candidate_id = $2)
         AND tstzrange(start_time, end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')`,
      [hold.interviewer_id, req.user.userId, hold.start_time, hold.end_time]
    );

    if (conflictResult.rows.length > 0) {
      const isCandidateConflict = conflictResult.rows.some(
        (row) => String(row.candidate_id) === String(req.user.userId)
      );
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: isCandidateConflict
          ? "This time overlaps an existing booking of yours."
          : "This availability slot is already booked.",
      });
    }

    if (hold.event_id !== null && hold.round_id !== null) {
      const duplicateRound = await client.query(
        `SELECT id
         FROM interview_bookings
         WHERE event_id = $1
           AND candidate_id = $2
           AND round_id = $3
           AND status = 'confirmed'`,
        [hold.event_id, req.user.userId, hold.round_id]
      );
      if (duplicateRound.rows.length > 0) {
        clientError = await rollback(client);
        transactionStarted = false;
        return res.status(409).json({
          message: "You already have a confirmed booking for this event round.",
        });
      }
    }

    // 5. Atomically insert confirmed booking while hold is still unexpired.
    const newBookingResult = await client.query(
      `INSERT INTO interview_bookings
         (availability_id, interviewer_id, candidate_id, start_time, end_time,
          event_id, round_id, room_id, status)
       SELECT availability_id, interviewer_id, $2, start_time, end_time,
              event_id, round_id, room_id, 'confirmed'
       FROM availability_holds
       WHERE id = $1
         AND candidate_id = $2
         AND expires_at > clock_timestamp()
       RETURNING id, availability_id, interviewer_id, candidate_id,
                 start_time, end_time, event_id, round_id, room_id, status, cancelled_at, created_at`,
      [hold.id, req.user.userId]
    );

    if (newBookingResult.rows.length === 0) {
      await client.query(
        `DELETE FROM availability_holds
         WHERE id = $1
           AND expires_at <= clock_timestamp()`,
        [hold.id]
      );
      await client.query("COMMIT");
      transactionStarted = false;
      return res.status(410).json({
        message: "The availability hold has expired.",
      });
    }

    const deletedHoldResult = await client.query(
      `DELETE FROM availability_holds
       WHERE id = $1
         AND candidate_id = $2
       RETURNING id`,
      [hold.id, req.user.userId]
    );

    if (deletedHoldResult.rows.length !== 1) {
      throw new Error("The candidate hold changed during booking confirmation.");
    }

    const createdBookingRow = newBookingResult.rows[0];
    let roomName = null;
    if (createdBookingRow.room_id !== undefined && createdBookingRow.room_id !== null) {
      const roomRes = await client.query(
        `SELECT name FROM rooms WHERE id = $1`,
        [createdBookingRow.room_id]
      );
      roomName = roomRes.rows[0]?.name ?? null;
    }

    const roundLabel = hold.round_id ? ` (${hold.round_id})` : "";
    const roomLabel = roomName ? ` in ${roomName}` : "";
    await createNotification(client, {
      userId: req.user.userId,
      type: "booking_confirmed",
      title: "Interview confirmed",
      message: `Your interview${roundLabel} is confirmed${roomLabel}.`,
      eventId: hold.event_id ?? null,
    });
    await createNotification(client, {
      userId: hold.interviewer_id,
      type: "booking_confirmed",
      title: "New interview booked",
      message: `An interview${roundLabel} was booked with you${roomLabel}.`,
      eventId: hold.event_id ?? null,
    });

    await client.query("COMMIT");
    transactionStarted = false;

    return res.status(201).json({
      message: "Interview booking confirmed.",
      booking: mapBooking({
        ...createdBookingRow,
        room_name: roomName,
      }),
    });
  } catch (error) {
    if (transactionStarted) {
      clientError = await rollback(client);
    }

    if (error.constraint === "interview_bookings_no_room_overlap") {
      return res.status(409).json({
        message: "No room is free at this time.",
      });
    }

    if (error.code === "23505" || error.code === "23P01") {
      return res.status(409).json({
        message: "This availability slot is already booked.",
      });
    }
    if (error.code === "23514") {
      return res.status(400).json({
        message: "Booking interval violates availability constraints.",
      });
    }

    console.error("Booking confirmation error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not confirm booking due to a server error.",
    });
  } finally {
    if (client) {
      client.release(clientError);
    }
  }
};

const releaseHold = async (req, res) => {
  const { holdId } = req.params;
  if (!isValidPositiveBigInt(holdId)) {
    return res.status(400).json({ message: "Hold id must be a positive integer." });
  }

  try {
    const result = await pool.query(
      `DELETE FROM availability_holds
       WHERE id = $1
         AND candidate_id = $2
         AND expires_at > clock_timestamp()
       RETURNING id`,
      [holdId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Active hold not found." });
    }

    return res.status(200).json({
      message: "Hold released successfully.",
      holdId: String(result.rows[0].id),
    });
  } catch (error) {
    console.error("Hold release error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not release hold due to a server error.",
    });
  }
};

const cancelBooking = async (req, res) => {
  const { bookingId } = req.params;
  if (!isValidPositiveBigInt(bookingId)) {
    return res.status(400).json({ message: "Booking id must be a positive integer." });
  }

  let client;
  let clientError;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionStarted = true;

    const bookingResult = await client.query(
      `SELECT b.id, b.candidate_id, b.interviewer_id, b.event_id,
              b.status, b.start_time > clock_timestamp() AS is_future,
              e.coordinator_id AS event_coordinator_id
       FROM interview_bookings b
       LEFT JOIN events e ON e.id = b.event_id
       WHERE b.id = $1
       FOR UPDATE OF b`,
      [bookingId]
    );

    if (bookingResult.rows.length === 0) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(404).json({ message: "Booking not found." });
    }

    const booking = bookingResult.rows[0];
    const userId = String(req.user.userId);
    const isAuthorized =
      (req.user.role === "candidate" && String(booking.candidate_id) === userId) ||
      (req.user.role === "interviewer" && String(booking.interviewer_id) === userId) ||
      (req.user.role === "coordinator" &&
        booking.event_id !== null &&
        String(booking.event_coordinator_id) === userId);

    if (!isAuthorized) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(403).json({
        message: "You do not have permission to cancel this booking.",
      });
    }

    if (booking.status === "cancelled") {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: "Booking is already cancelled.",
      });
    }

    if (!booking.is_future) {
      clientError = await rollback(client);
      transactionStarted = false;
      return res.status(409).json({
        message: "Past bookings cannot be cancelled.",
      });
    }

    const updated = await client.query(
      `UPDATE interview_bookings
       SET status = 'cancelled',
           cancelled_at = clock_timestamp(),
           cancelled_by = $2
       WHERE id = $1
       RETURNING id, status, cancelled_at, cancelled_by`,
      [bookingId, req.user.userId]
    );

    const recipients = new Set();
    for (const id of [
      booking.candidate_id,
      booking.interviewer_id,
      booking.event_coordinator_id,
    ]) {
      if (id !== null && id !== undefined && String(id) !== userId) {
        recipients.add(String(id));
      }
    }
    for (const recipientId of recipients) {
      await createNotification(client, {
        userId: Number(recipientId),
        type: "booking_cancelled",
        title: "Interview cancelled",
        message: `Interview booking #${bookingId} was cancelled.`,
        eventId: booking.event_id ?? null,
      });
    }

    await client.query("COMMIT");
    transactionStarted = false;

    return res.status(200).json({
      message: "Booking cancelled successfully.",
      booking: {
        id: String(updated.rows[0].id),
        status: updated.rows[0].status,
        cancelledAt: updated.rows[0].cancelled_at,
        cancelledBy: updated.rows[0].cancelled_by,
      },
    });
  } catch (error) {
    if (transactionStarted) {
      clientError = await rollback(client);
    }
    console.error("Booking cancellation error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not cancel booking due to a server error.",
    });
  } finally {
    if (client) {
      client.release(clientError);
    }
  }
};

const listMyBookings = async (req, res) => {
  const statusFilter = parseStatusFilter(req.query.status);
  if (!statusFilter) {
    return res.status(400).json({
      message: "status must be confirmed, cancelled, or all.",
    });
  }

  try {
    const params = [req.user.userId];
    let statusClause = "";
    if (statusFilter !== "all") {
      params.push(statusFilter);
      statusClause = ` AND b.status = $${params.length}`;
    }

    const result = await pool.query(
      `SELECT b.id, b.availability_id, b.interviewer_id,
              b.start_time, b.end_time, b.event_id, b.round_id,
              b.room_id, r.name AS room_name,
              b.status, b.cancelled_at
       FROM interview_bookings b
       LEFT JOIN rooms r ON r.id = b.room_id
       WHERE b.candidate_id = $1${statusClause}
       ORDER BY b.start_time ASC, b.id ASC`,
      params
    );

    return res.status(200).json({
      bookings: result.rows.map((row) => ({
        id: String(row.id),
        availabilityId: String(row.availability_id),
        interviewerId: row.interviewer_id,
        startTime: row.start_time,
        endTime: row.end_time,
        eventId: row.event_id !== undefined && row.event_id !== null ? String(row.event_id) : null,
        roundId: row.round_id ?? null,
        roomId: row.room_id !== undefined && row.room_id !== null ? String(row.room_id) : null,
        roomName: row.room_name ?? null,
        status: row.status,
        cancelledAt: row.cancelled_at ?? null,
      })),
    });
  } catch (error) {
    console.error("Booking lookup error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not retrieve bookings due to a server error.",
    });
  }
};

const listInterviewerBookings = async (req, res) => {
  const statusFilter = parseStatusFilter(req.query.status);
  if (!statusFilter) {
    return res.status(400).json({
      message: "status must be confirmed, cancelled, or all.",
    });
  }

  const from = req.query.from;
  const to = req.query.to;
  if (from !== undefined && !isValidTimestamp(from)) {
    return res.status(400).json({
      message: "from must be a valid ISO 8601 timestamp with a timezone.",
    });
  }
  if (to !== undefined && !isValidTimestamp(to)) {
    return res.status(400).json({
      message: "to must be a valid ISO 8601 timestamp with a timezone.",
    });
  }
  if (from !== undefined && to !== undefined && Date.parse(to) <= Date.parse(from)) {
    return res.status(400).json({
      message: "to must be later than from.",
    });
  }

  try {
    const params = [req.user.userId];
    const clauses = ["b.interviewer_id = $1"];
    if (statusFilter !== "all") {
      params.push(statusFilter);
      clauses.push(`b.status = $${params.length}`);
    }
    if (from !== undefined) {
      params.push(from);
      clauses.push(`b.end_time > $${params.length}::timestamptz`);
    }
    if (to !== undefined) {
      params.push(to);
      clauses.push(`b.start_time < $${params.length}::timestamptz`);
    }

    const result = await pool.query(
      `SELECT b.id, b.availability_id, b.candidate_id,
              u.name AS candidate_name, u.email AS candidate_email,
              b.start_time, b.end_time, b.event_id, b.round_id,
              b.room_id, r.name AS room_name,
              b.status, b.cancelled_at
       FROM interview_bookings b
       JOIN users u ON u.id = b.candidate_id
       LEFT JOIN rooms r ON r.id = b.room_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY b.start_time ASC, b.id ASC`,
      params
    );

    return res.status(200).json({
      bookings: result.rows.map((row) => ({
        id: String(row.id),
        availabilityId: String(row.availability_id),
        candidateId: row.candidate_id,
        candidateName: row.candidate_name,
        candidateEmail: row.candidate_email,
        startTime: row.start_time,
        endTime: row.end_time,
        eventId: row.event_id !== undefined && row.event_id !== null ? String(row.event_id) : null,
        roundId: row.round_id ?? null,
        roomId: row.room_id !== undefined && row.room_id !== null ? String(row.room_id) : null,
        roomName: row.room_name ?? null,
        status: row.status,
        cancelledAt: row.cancelled_at ?? null,
      })),
    });
  } catch (error) {
    console.error("Interviewer booking lookup error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not retrieve interviewer bookings due to a server error.",
    });
  }
};

const listEventBookings = async (req, res) => {
  const eventId = req.params.id;
  if (!isValidPositiveBigInt(eventId)) {
    return res.status(400).json({
      error: { code: "INVALID_EVENT_ID", message: "Event id must be a positive integer." },
    });
  }

  const statusFilter = parseStatusFilter(req.query.status);
  if (!statusFilter) {
    return res.status(400).json({
      error: { code: "INVALID_STATUS", message: "status must be confirmed, cancelled, or all." },
    });
  }

  const roundId = req.query.roundId;
  if (roundId !== undefined && (typeof roundId !== "string" || !roundId.trim() || roundId.trim().length > 100)) {
    return res.status(400).json({
      error: { code: "INVALID_ROUND_ID", message: "roundId must be a non-empty string." },
    });
  }

  try {
    const ownedEvent = await pool.query(
      `SELECT id FROM events WHERE id = $1 AND coordinator_id = $2`,
      [eventId, req.user.userId]
    );
    if (ownedEvent.rows.length === 0) {
      return res.status(404).json({
        error: { code: "EVENT_NOT_FOUND", message: "Event not found." },
      });
    }

    const params = [eventId];
    const clauses = ["b.event_id = $1"];
    if (statusFilter !== "all") {
      params.push(statusFilter);
      clauses.push(`b.status = $${params.length}`);
    }
    if (roundId !== undefined) {
      params.push(roundId.trim());
      clauses.push(`b.round_id = $${params.length}`);
    }

    const result = await pool.query(
      `SELECT b.id, b.availability_id, b.candidate_id,
              cu.name AS candidate_name, cu.email AS candidate_email,
              b.interviewer_id, iu.name AS interviewer_name, iu.email AS interviewer_email,
              b.round_id, b.room_id, r.name AS room_name,
              b.start_time, b.end_time, b.status, b.cancelled_at
       FROM interview_bookings b
       JOIN users cu ON cu.id = b.candidate_id
       JOIN users iu ON iu.id = b.interviewer_id
       LEFT JOIN rooms r ON r.id = b.room_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY b.start_time ASC, b.id ASC`,
      params
    );

    return res.status(200).json({
      bookings: result.rows.map((row) => ({
        id: String(row.id),
        availabilityId: String(row.availability_id),
        candidateId: row.candidate_id,
        candidateName: row.candidate_name,
        candidateEmail: row.candidate_email,
        interviewerId: row.interviewer_id,
        interviewerName: row.interviewer_name,
        interviewerEmail: row.interviewer_email,
        roundId: row.round_id ?? null,
        roomId: row.room_id !== undefined && row.room_id !== null ? String(row.room_id) : null,
        roomName: row.room_name ?? null,
        startTime: row.start_time,
        endTime: row.end_time,
        status: row.status,
        cancelledAt: row.cancelled_at ?? null,
      })),
    });
  } catch (error) {
    console.error("Event booking lookup error:", error.code || "database error");
    return res.status(500).json({
      error: {
        code: "EVENT_BOOKINGS_FAILED",
        message: "Event bookings could not be retrieved due to a server error.",
      },
    });
  }
};

module.exports = {
  CANDIDATE_LOCK_NAMESPACE,
  INTERVIEWER_LOCK_NAMESPACE,
  cancelBooking,
  confirmBooking,
  createHold,
  listEventBookings,
  listInterviewerBookings,
  listMyBookings,
  releaseHold,
};
