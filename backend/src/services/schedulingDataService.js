const {
  clipIntervals,
  floorTimestampToMsIso,
  roundIntervalInwardToMs,
  roundIntervalOutwardToMs,
  subtractIntervals,
  toMillis,
} = require("../utils/intervals");

const resolveNowMs = (now) => {
  const value = now === undefined ? Date.now() : toMillis(now);
  if (!Number.isFinite(value)) {
    throw new Error("Scheduling reference time must be a valid timestamp.");
  }
  return value;
};

const normalizeSkill = (value) =>
  value.trim().toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ");

const missingDataError = (message, path) => {
  const error = new Error(message);
  error.statusCode = 409;
  error.code = "MISSING_SCHEDULING_DATA";
  error.path = path;
  return error;
};

const normalizedSkills = (skills, path) => {
  if (
    !Array.isArray(skills) ||
    skills.some((skill) => typeof skill !== "string" || !skill.trim())
  ) {
    throw missingDataError("Scheduling skills contain invalid values.", path);
  }
  return [...new Set(skills.map(normalizeSkill))];
};

const loadSchedulingContext = async (pool, eventId, coordinatorId, { now } = {}) => {
  const nowMs = resolveNowMs(now);
  // Strictly greater than `now` so exact 5-minute boundaries advance to the next slot
  // and generated start times align with Phase 2's `start_time > clock_timestamp()` rule.
  const effectiveStartIso = new Date(nowMs + 1).toISOString();

  const eventResult = await pool.query(
    `SELECT id, time_zone, start_date::text AS start_date,
            end_date::text AS end_date,
            candidate_buffer_minutes, interviewer_buffer_minutes,
            (start_date::timestamp AT TIME ZONE time_zone) AS range_start,
            ((end_date + 1)::timestamp AT TIME ZONE time_zone) AS range_end,
            ((end_date + 1)::timestamp AT TIME ZONE time_zone)::text AS range_end_exact
     FROM events
     WHERE id = $1
       AND coordinator_id = $2
       AND is_active = TRUE`,
    [eventId, coordinatorId]
  );

  if (eventResult.rows.length === 0) {
    const error = new Error("Event not found.");
    error.statusCode = 404;
    error.code = "EVENT_NOT_FOUND";
    error.path = "eventId";
    throw error;
  }

  const event = eventResult.rows[0];
  const [
    hoursResult,
    roundsResult,
    candidatesResult,
    interviewersResult,
    conflictsResult,
    roomsResult,
  ] = await Promise.all([
      pool.query(
        `SELECT day_of_week, start_time::text AS start_time,
                end_time::text AS end_time
         FROM event_working_hours
         WHERE event_id = $1
         ORDER BY CASE day_of_week
           WHEN 'MONDAY' THEN 1 WHEN 'TUESDAY' THEN 2
           WHEN 'WEDNESDAY' THEN 3 WHEN 'THURSDAY' THEN 4
           WHEN 'FRIDAY' THEN 5 WHEN 'SATURDAY' THEN 6 ELSE 7 END,
           start_time`,
        [eventId]
      ),
      pool.query(
        `SELECT round_id, round_order, duration_minutes, required_skills
         FROM event_rounds
         WHERE event_id = $1
         ORDER BY round_order`,
        [eventId]
      ),
      pool.query(
        `SELECT u.id AS candidate_id,
                EXISTS (
                  SELECT 1
                  FROM event_candidate_availability any_a
                  WHERE any_a.event_id = ec.event_id
                    AND any_a.candidate_id = ec.candidate_id
                ) AS has_any_availability,
                CASE WHEN a.id IS NULL THEN NULL
                     ELSE GREATEST(a.start_time, $2::timestamptz) END AS start_time,
                CASE WHEN a.id IS NULL THEN NULL
                     ELSE LEAST(a.end_time, $3::timestamptz) END AS end_time,
                CASE WHEN a.id IS NULL THEN NULL
                     ELSE GREATEST(a.start_time, $2::timestamptz)::text END AS start_time_exact,
                CASE WHEN a.id IS NULL THEN NULL
                     ELSE LEAST(a.end_time, $3::timestamptz)::text END AS end_time_exact
         FROM event_candidates ec
         JOIN users u ON u.id = ec.candidate_id AND u.role = 'candidate'
         LEFT JOIN event_candidate_availability a
           ON a.event_id = ec.event_id AND a.candidate_id = ec.candidate_id
          AND a.start_time < $3 AND a.end_time > $2
         WHERE ec.event_id = $1
         ORDER BY u.id, a.start_time`,
        [eventId, event.range_start, event.range_end]
      ),
      pool.query(
        `SELECT DISTINCT u.id AS interviewer_id, u.name AS interviewer_name, u.skill_tags,
                (a.id IS NOT NULL) AS has_event_availability,
                EXISTS (
                  SELECT 1
                  FROM interviewer_availability any_a
                  WHERE any_a.interviewer_id = u.id
                ) AS has_any_availability
         FROM users u
         LEFT JOIN interviewer_availability a
           ON a.interviewer_id = u.id
          AND a.start_time < $2
          AND a.end_time > $1
         WHERE u.role = 'interviewer'
         ORDER BY u.id`,
        [event.range_start, event.range_end]
      ),
      pool.query(
        `SELECT b.candidate_id, b.interviewer_id, b.room_id, b.start_time, b.end_time,
                b.start_time::text AS start_time_exact,
                b.end_time::text AS end_time_exact
         FROM interview_bookings b
         WHERE b.status = 'confirmed'
           AND b.start_time < $1 AND b.end_time > $2
         UNION ALL
         SELECT h.candidate_id, h.interviewer_id, h.room_id, h.start_time, h.end_time,
                h.start_time::text AS start_time_exact,
                h.end_time::text AS end_time_exact
         FROM availability_holds h
         WHERE h.expires_at > clock_timestamp()
           AND h.start_time < $1 AND h.end_time > $2`,
        [event.range_end, event.range_start]
      ),
      pool.query(
        `SELECT id, name
         FROM rooms
         ORDER BY id ASC`
      ),
    ]);

  const hasEventInterviewerAvailability = interviewersResult.rows.some(
    (row) => row.has_event_availability !== false
  );
  const requiredData = [
    [hoursResult.rows.length > 0, "Event working hours are not configured.", "workingHours"],
    [roundsResult.rows.length > 0, "Event interview rounds are not configured.", "rounds"],
    [candidatesResult.rows.length > 0, "No candidates are enrolled in this event.", "candidates"],
    [hasEventInterviewerAvailability, "No interviewers have availability during this event.", "interviewers"],
  ];
  for (const [available, message, path] of requiredData) {
    if (!available) {
      throw missingDataError(message, path);
    }
  }

  const conflictsByCandidate = new Map();
  const conflictsByInterviewer = new Map();
  const conflictsByRoom = new Map();
  for (const conflict of conflictsResult.rows) {
    // Round blocked intervals outward so sub-millisecond bookings/holds are never shrunk.
    const interval = roundIntervalOutwardToMs(
      conflict.start_time_exact ?? conflict.start_time,
      conflict.end_time_exact ?? conflict.end_time
    );
    if (!interval) {
      continue;
    }
    const candidateKey = String(conflict.candidate_id);
    const interviewerKey = String(conflict.interviewer_id);
    conflictsByCandidate.set(candidateKey, [
      ...(conflictsByCandidate.get(candidateKey) || []),
      interval,
    ]);
    conflictsByInterviewer.set(interviewerKey, [
      ...(conflictsByInterviewer.get(interviewerKey) || []),
      interval,
    ]);
    if (conflict.room_id !== undefined && conflict.room_id !== null) {
      const roomKey = String(conflict.room_id);
      conflictsByRoom.set(roomKey, [
        ...(conflictsByRoom.get(roomKey) || []),
        interval,
      ]);
    }
  }

  const candidatesById = new Map();
  for (const row of candidatesResult.rows) {
    const id = String(row.candidate_id);
    if (!candidatesById.has(id)) {
      candidatesById.set(id, {
        candidateId: id,
        hasAnyAvailability: Boolean(row.has_any_availability),
        availabilityIntervals: [],
      });
    } else if (row.has_any_availability) {
      candidatesById.get(id).hasAnyAvailability = true;
    }
    const rawStart = row.start_time_exact ?? row.start_time;
    const rawEnd = row.end_time_exact ?? row.end_time;
    if (rawStart && rawEnd) {
      // Round availability inward so solver outputs remain strictly inside PostgreSQL's microsecond window.
      const safeInterval = roundIntervalInwardToMs(rawStart, rawEnd);
      if (safeInterval) {
        candidatesById.get(id).availabilityIntervals.push(safeInterval);
      }
    }
  }

  const rangeEndIso = floorTimestampToMsIso(event.range_end_exact ?? event.range_end);
  const allCandidates = [...candidatesById.values()];
  const eligibleCandidates = [];
  const excludedCandidates = [];
  const candidateDiagnosticsById = new Map();

  for (const candidate of allCandidates) {
    const rawIntervals = [...candidate.availabilityIntervals];
    const futureRawIntervals = clipIntervals(
      rawIntervals,
      effectiveStartIso,
      rangeEndIso
    );
    const candidateConflicts = conflictsByCandidate.get(candidate.candidateId) || [];

    // Subtract bookings/holds (including buffers) BEFORE clipping to future
    // so post-booking buffers that cross `now` are preserved accurately.
    const freeIntervals = subtractIntervals(
      rawIntervals,
      candidateConflicts,
      Number(event.candidate_buffer_minutes)
    );
    candidate.availabilityIntervals = clipIntervals(
      freeIntervals,
      effectiveStartIso,
      rangeEndIso
    );
    candidate.breaks = [];

    const futureWithoutConflicts = subtractIntervals(
      futureRawIntervals,
      candidateConflicts,
      Number(event.candidate_buffer_minutes)
    );
    const conflictEliminatedFuture =
      futureRawIntervals.length > 0 &&
      candidateConflicts.length > 0 &&
      futureWithoutConflicts.length === 0;

    candidateDiagnosticsById.set(candidate.candidateId, {
      hasAnyAvailability:
        Boolean(candidate.hasAnyAvailability) || rawIntervals.length > 0,
      rawIntervalCount: rawIntervals.length,
      futureRawIntervalCount: futureRawIntervals.length,
      conflictIntervalCount: candidateConflicts.length,
      conflictEliminatedFuture,
    });

    if (candidate.availabilityIntervals.length > 0) {
      eligibleCandidates.push({
        candidateId: candidate.candidateId,
        availabilityIntervals: candidate.availabilityIntervals,
        breaks: candidate.breaks,
      });
    } else {
      excludedCandidates.push({ candidateId: candidate.candidateId });
    }
  }

  const interviewerIds = interviewersResult.rows.map((row) => String(row.interviewer_id));
  const interviewerAvailabilityResult = await pool.query(
    `SELECT u.id AS interviewer_id,
            GREATEST(a.start_time, $2::timestamptz) AS start_time,
            LEAST(a.end_time, $3::timestamptz) AS end_time,
            GREATEST(a.start_time, $2::timestamptz)::text AS start_time_exact,
            LEAST(a.end_time, $3::timestamptz)::text AS end_time_exact
     FROM users u
     JOIN interviewer_availability a ON a.interviewer_id = u.id
     WHERE u.role = 'interviewer'
       AND u.id = ANY($1::integer[])
       AND a.start_time < $3
       AND a.end_time > $2
     ORDER BY u.id, a.start_time`,
    [interviewerIds, event.range_start, event.range_end]
  );

  const availabilityByInterviewer = new Map();
  for (const row of interviewerAvailabilityResult.rows) {
    const safeInterval = roundIntervalInwardToMs(
      row.start_time_exact ?? row.start_time,
      row.end_time_exact ?? row.end_time
    );
    if (!safeInterval) {
      continue;
    }
    const id = String(row.interviewer_id);
    availabilityByInterviewer.set(id, [
      ...(availabilityByInterviewer.get(id) || []),
      safeInterval,
    ]);
  }

  const interviewerDiagnosticsPool = [];
  const eligibleInterviewers = interviewersResult.rows
    .map((row) => {
      const id = String(row.interviewer_id);
      const rawIntervals = availabilityByInterviewer.get(id) || [];
      const ivConflicts = conflictsByInterviewer.get(id) || [];
      const futureRawIntervals = clipIntervals(
        rawIntervals,
        effectiveStartIso,
        rangeEndIso
      );
      const freeIntervals = subtractIntervals(
        rawIntervals,
        ivConflicts,
        Number(event.interviewer_buffer_minutes)
      );
      const futureFreeIntervals = clipIntervals(
        freeIntervals,
        effectiveStartIso,
        rangeEndIso
      );
      const futureWithoutConflicts = subtractIntervals(
        futureRawIntervals,
        ivConflicts,
        Number(event.interviewer_buffer_minutes)
      );
      const conflictEliminatedFuture =
        futureRawIntervals.length > 0 &&
        ivConflicts.length > 0 &&
        futureWithoutConflicts.length === 0;
      const skills = normalizedSkills(row.skill_tags || [], "interviewers.skills");
      interviewerDiagnosticsPool.push({
        interviewerId: id,
        skills,
        hasAnyAvailability:
          Boolean(row.has_any_availability) || rawIntervals.length > 0,
        hasEventAvailability:
          row.has_event_availability !== undefined
            ? Boolean(row.has_event_availability)
            : rawIntervals.length > 0,
        rawIntervalCount: rawIntervals.length,
        futureRawIntervalCount: futureRawIntervals.length,
        futureFreeIntervalCount: futureFreeIntervals.length,
        conflictIntervalCount: ivConflicts.length,
        conflictEliminatedFuture,
      });
      return {
        interviewerId: id,
        skills,
        availabilityIntervals: futureFreeIntervals,
        breaks: [],
      };
    })
    .filter((interviewer) => interviewer.availabilityIntervals.length > 0);

  const baseRequest = {
    eventId: String(event.id),
    timeZone: event.time_zone,
    dateRange: {
      startDate: event.start_date,
      endDate: event.end_date,
    },
    workingHours: hoursResult.rows.map((row) => ({
      dayOfWeek: row.day_of_week,
      startTime: row.start_time,
      endTime: row.end_time,
    })),
    bufferMinutes: {
      candidate: Number(event.candidate_buffer_minutes),
      interviewer: Number(event.interviewer_buffer_minutes),
    },
    rounds: roundsResult.rows.map((row) => ({
      roundId: row.round_id,
      order: Number(row.round_order),
      durationMinutes: Number(row.duration_minutes),
      requiredSkills: normalizedSkills(
        row.required_skills || [],
        `rounds.${row.round_id}.requiredSkills`
      ),
    })),
    rooms: (roomsResult?.rows || []).map((row) => ({
      roomId: String(row.id),
      busyIntervals: conflictsByRoom.get(String(row.id)) || [],
    })),
  };

  const interviewerNamesById = Object.fromEntries(
    interviewersResult.rows.map((row) => [
      String(row.interviewer_id),
      row.interviewer_name ?? null,
    ])
  );

  return {
    now: new Date(nowMs).toISOString(),
    solverRequest: {
      ...baseRequest,
      candidates: eligibleCandidates,
      interviewers: eligibleInterviewers,
    },
    fullRequest: {
      ...baseRequest,
      candidates: allCandidates,
      interviewers: eligibleInterviewers,
    },
    eligibleCandidates,
    excludedCandidates,
    eligibleInterviewers,
    interviewerNamesById,
    candidateDiagnosticsById,
    interviewerDiagnosticsPool,
  };
};

const loadSchedulingRequest = async (pool, eventId, coordinatorId, options) => {
  const context = await loadSchedulingContext(pool, eventId, coordinatorId, options);
  return context.solverRequest;
};

module.exports = { loadSchedulingContext, loadSchedulingRequest };
