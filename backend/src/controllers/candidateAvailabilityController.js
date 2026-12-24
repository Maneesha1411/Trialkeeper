const pool = require("../config/db");
const {
  isValidPositiveBigInt,
  isValidPositiveInt,
  isValidTimestamp,
} = require("../utils/validators");
const {
  getWorkingHourIntervals,
  hasAllRequiredSkills,
  intersectIntervals,
  subtractAvailabilityWindows,
  subtractIntervals,
  toMillis,
} = require("../utils/intervals");

const errorResponse = (res, status, code, message) =>
  res.status(status).json({ error: { code, message } });

const candidateIdFromRequest = (req) => {
  const value = req.user && req.user.userId;
  return isValidPositiveInt(value) ? Number(value) : null;
};

const loadEnrolledActiveEvent = async (eventId, candidateId) => {
  const result = await pool.query(
    `SELECT e.id,
            e.time_zone,
            e.start_date::text AS start_date,
            e.end_date::text AS end_date,
            (e.start_date::timestamp AT TIME ZONE e.time_zone) AS range_start,
            ((e.end_date + 1)::timestamp AT TIME ZONE e.time_zone) AS range_end
     FROM events e
     JOIN event_candidates ec ON ec.event_id = e.id
     WHERE e.id = $1
       AND ec.candidate_id = $2
       AND e.is_active = TRUE`,
    [eventId, candidateId]
  );
  return result.rows[0] || null;
};

const validateEventAndCandidate = (req, res) => {
  if (!isValidPositiveBigInt(req.params.id)) {
    errorResponse(res, 400, "INVALID_EVENT_ID", "Event id must be a positive integer.");
    return null;
  }
  const candidateId = candidateIdFromRequest(req);
  if (candidateId === null) {
    errorResponse(res, 401, "INVALID_TOKEN", "The authenticated candidate is invalid.");
    return null;
  }
  return { eventId: req.params.id, candidateId };
};

const listOwnEventAvailability = async (req, res) => {
  const ids = validateEventAndCandidate(req, res);
  if (!ids) {
    return;
  }

  try {
    const event = await loadEnrolledActiveEvent(ids.eventId, ids.candidateId);
    if (!event) {
      return errorResponse(res, 404, "EVENT_NOT_FOUND", "Event not found.");
    }

    const result = await pool.query(
      `SELECT id, start_time, end_time, created_at
       FROM event_candidate_availability
       WHERE event_id = $1
         AND candidate_id = $2
       ORDER BY start_time ASC, id ASC`,
      [ids.eventId, ids.candidateId]
    );

    return res.status(200).json({
      availability: result.rows,
    });
  } catch (error) {
    console.error("Candidate availability lookup error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not retrieve availability due to a server error.",
    });
  }
};

const createOwnEventAvailability = async (req, res) => {
  const ids = validateEventAndCandidate(req, res);
  if (!ids) {
    return;
  }

  const body = req.body;
  const requestFields = body && typeof body === "object" ? Object.keys(body) : [];
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    requestFields.some((field) => !["startTime", "endTime"].includes(field))
  ) {
    return res.status(400).json({
      message: "Request body must contain only startTime and endTime.",
    });
  }

  const { startTime, endTime } = body;
  if (!isValidTimestamp(startTime) || !isValidTimestamp(endTime)) {
    return res.status(400).json({
      message: "startTime and endTime must be valid ISO 8601 timestamps with a timezone.",
    });
  }

  if (Date.parse(endTime) <= Date.parse(startTime)) {
    return res.status(400).json({
      message: "endTime must be later than startTime.",
    });
  }

  try {
    const event = await loadEnrolledActiveEvent(ids.eventId, ids.candidateId);
    if (!event) {
      return errorResponse(res, 404, "EVENT_NOT_FOUND", "Event not found.");
    }

    const startMs = Date.parse(startTime);
    const endMs = Date.parse(endTime);
    const rangeStartMs = toMillis(event.range_start);
    const rangeEndMs = toMillis(event.range_end);
    if (
      Number.isFinite(rangeStartMs) &&
      Number.isFinite(rangeEndMs) &&
      (startMs < rangeStartMs || endMs > rangeEndMs)
    ) {
      return res.status(400).json({
        message: "Availability must be within the event dates.",
      });
    }

    const result = await pool.query(
      `INSERT INTO event_candidate_availability
         (event_id, candidate_id, start_time, end_time)
       VALUES ($1, $2, $3, $4)
       RETURNING id, start_time, end_time, created_at`,
      [ids.eventId, ids.candidateId, startTime, endTime]
    );

    return res.status(201).json({
      message: "Availability created successfully.",
      availability: result.rows[0],
    });
  } catch (error) {
    if (error.code === "23P01") {
      return res.status(409).json({
        message: "This availability overlaps an existing slot.",
      });
    }
    if (error.code === "23503") {
      return errorResponse(res, 404, "EVENT_NOT_FOUND", "Event not found.");
    }
    console.error("Candidate availability creation error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not create availability due to a server error.",
    });
  }
};

const deleteOwnFutureEventAvailability = async (req, res) => {
  const ids = validateEventAndCandidate(req, res);
  if (!ids) {
    return;
  }

  const { slotId } = req.params;
  if (!isValidPositiveBigInt(slotId)) {
    return res.status(400).json({
      message: "Availability id must be a positive integer.",
    });
  }

  try {
    const event = await loadEnrolledActiveEvent(ids.eventId, ids.candidateId);
    if (!event) {
      return errorResponse(res, 404, "EVENT_NOT_FOUND", "Event not found.");
    }

    const result = await pool.query(
      `DELETE FROM event_candidate_availability
       WHERE id = $1
         AND event_id = $2
         AND candidate_id = $3
         AND start_time > clock_timestamp()
       RETURNING id`,
      [slotId, ids.eventId, ids.candidateId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        message: "Future availability slot not found.",
      });
    }

    return res.status(200).json({
      message: "Availability deleted successfully.",
    });
  } catch (error) {
    console.error("Candidate availability deletion error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not delete availability due to a server error.",
    });
  }
};

const getEventSlots = async (req, res) => {
  const ids = validateEventAndCandidate(req, res);
  if (!ids) {
    return;
  }

  const rawRoundId = req.query.roundId;
  let roundId = null;
  if (rawRoundId !== undefined) {
    if (
      typeof rawRoundId !== "string" ||
      !rawRoundId.trim() ||
      rawRoundId.trim().length > 100
    ) {
      return errorResponse(res, 400, "INVALID_ROUND_ID", "roundId must be a non-empty string.");
    }
    roundId = rawRoundId.trim();
  }

  try {
    const event = await loadEnrolledActiveEvent(ids.eventId, ids.candidateId);
    if (!event) {
      return errorResponse(res, 404, "EVENT_NOT_FOUND", "Event not found.");
    }

    let minDurationMinutes = 0;
    let requiredSkills = [];
    if (roundId !== null) {
      const roundResult = await pool.query(
        `SELECT duration_minutes, required_skills
         FROM event_rounds
         WHERE event_id = $1 AND round_id = $2`,
        [ids.eventId, roundId]
      );
      if (roundResult.rows.length === 0) {
        return errorResponse(res, 404, "ROUND_NOT_FOUND", "Interview round not found.");
      }
      minDurationMinutes = Number(roundResult.rows[0].duration_minutes);
      requiredSkills = Array.isArray(roundResult.rows[0].required_skills)
        ? roundResult.rows[0].required_skills
        : [];
    }

    const [
      workingHoursResult,
      windowsResult,
      blockedResult,
      candidateBookingsResult,
    ] = await Promise.all([
      pool.query(
        `SELECT day_of_week, start_time::text AS start_time, end_time::text AS end_time
         FROM event_working_hours
         WHERE event_id = $1`,
        [ids.eventId]
      ),
      pool.query(
        `SELECT a.id, a.interviewer_id, a.start_time, a.end_time,
                u.skill_tags,
                clock_timestamp() AS db_now
         FROM interviewer_availability a
         JOIN users u ON u.id = a.interviewer_id
         WHERE a.start_time < $2
           AND a.end_time > GREATEST($1::timestamptz, clock_timestamp())
         ORDER BY a.start_time ASC, a.id ASC`,
        [event.range_start, event.range_end]
      ),
      pool.query(
        `SELECT b.interviewer_id, b.start_time, b.end_time
         FROM interview_bookings b
         WHERE b.status = 'confirmed'
           AND b.start_time < $2
           AND b.end_time > GREATEST($1::timestamptz, clock_timestamp())
         UNION ALL
         SELECT h.interviewer_id, h.start_time, h.end_time
         FROM availability_holds h
         WHERE h.expires_at > clock_timestamp()
           AND h.candidate_id <> $3
           AND h.start_time < $2
           AND h.end_time > GREATEST($1::timestamptz, clock_timestamp())`,
        [event.range_start, event.range_end, ids.candidateId]
      ),
      pool.query(
        `SELECT b.start_time, b.end_time
         FROM interview_bookings b
         WHERE b.status = 'confirmed'
           AND b.candidate_id = $3
           AND b.start_time < $2
           AND b.end_time > GREATEST($1::timestamptz, clock_timestamp())`,
        [event.range_start, event.range_end, ids.candidateId]
      ),
    ]);

    const workingHourIntervals = getWorkingHourIntervals(
      event.start_date,
      event.end_date,
      event.time_zone,
      workingHoursResult.rows
    );

    if (windowsResult.rows.length === 0 || workingHourIntervals.length === 0) {
      return res.status(200).json({ slots: [] });
    }

    const eligibleWindows = roundId !== null
      ? windowsResult.rows.filter((row) =>
          hasAllRequiredSkills(row.skill_tags || [], requiredSkills)
        )
      : windowsResult.rows;

    if (eligibleWindows.length === 0) {
      return res.status(200).json({ slots: [] });
    }

    const dbNowMs = toMillis(windowsResult.rows[0].db_now);
    const effectiveRangeStart = Math.max(
      toMillis(event.range_start),
      Number.isFinite(dbNowMs) ? dbNowMs : Date.now()
    );

    const blockedByInterviewer = new Map();
    for (const row of blockedResult.rows) {
      const key = String(row.interviewer_id);
      blockedByInterviewer.set(key, [
        ...(blockedByInterviewer.get(key) || []),
        { startTime: row.start_time, endTime: row.end_time },
      ]);
    }

    const candidateBlocked = candidateBookingsResult.rows.map((row) => ({
      startTime: row.start_time,
      endTime: row.end_time,
    }));

    const minDurationMs = minDurationMinutes * 60 * 1000;
    const rawSlots = subtractAvailabilityWindows(
      eligibleWindows.map((row) => ({
        availabilityId: String(row.id),
        interviewerId: String(row.interviewer_id),
        startTime: row.start_time,
        endTime: row.end_time,
      })),
      blockedByInterviewer,
      {
        rangeStart: effectiveRangeStart,
        rangeEnd: event.range_end,
        minDurationMinutes: 0,
      }
    );

    const slots = rawSlots.flatMap((slot) => {
      const inWorkingHours = intersectIntervals([slot], workingHourIntervals);
      const afterCandidate = candidateBlocked.length === 0
        ? inWorkingHours
        : subtractIntervals(inWorkingHours, candidateBlocked, 0);
      return afterCandidate
        .filter((part) => toMillis(part.endTime) - toMillis(part.startTime) >= minDurationMs)
        .map((part) => ({
          availabilityId: slot.availabilityId,
          startTime: part.startTime,
          endTime: part.endTime,
        }));
    });

    return res.status(200).json({ slots });
  } catch (error) {
    console.error("Event slots lookup error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not retrieve event slots due to a server error.",
    });
  }
};

module.exports = {
  listOwnEventAvailability,
  createOwnEventAvailability,
  deleteOwnFutureEventAvailability,
  getEventSlots,
};
