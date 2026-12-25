const {
  CANDIDATE_LOCK_NAMESPACE,
  INTERVIEWER_LOCK_NAMESPACE,
} = require("../controllers/bookingController");
const { createNotification } = require("./notificationService");
const { parseTimestampMicros } = require("../utils/intervals");
const { isWithinWorkingHours, normalizeSkill } = require("./schedulingValidation");
const {
  SCHEDULE_COLUMNS,
  createHttpError,
  mapScheduleMetadata,
} = require("./schedulePersistenceService");

const MICROS_PER_MINUTE = 60_000_000n;

const compareNumericIds = (left, right) => {
  const diff = Number(left) - Number(right);
  return diff !== 0 ? diff : String(left).localeCompare(String(right));
};

const compareAvailabilityLockOrder = (left, right) => {
  const intDiff = compareNumericIds(left.interviewer_id, right.interviewer_id);
  if (intDiff !== 0) {
    return intDiff;
  }
  const startDiff = left.startUs < right.startUs ? -1 : left.startUs > right.startUs ? 1 : 0;
  if (startDiff !== 0) {
    return startDiff;
  }
  const endDiff = left.endUs < right.endUs ? -1 : left.endUs > right.endUs ? 1 : 0;
  if (endDiff !== 0) {
    return endDiff;
  }
  return compareNumericIds(left.id, right.id);
};

const mapPublishedBooking = (row, roomName = null, interviewerName = null) => ({
  id: String(row.id),
  availabilityId: String(row.availability_id),
  interviewerId: row.interviewer_id,
  interviewerName: interviewerName ?? row.interviewer_name ?? null,
  candidateId: row.candidate_id,
  startTime: row.start_time,
  endTime: row.end_time,
  eventId: row.event_id === null || row.event_id === undefined ? null : String(row.event_id),
  roundId: row.round_id ?? null,
  roomId: row.room_id === null || row.room_id === undefined ? null : String(row.room_id),
  roomName: roomName ?? row.room_name ?? null,
  status: row.status,
  cancelledAt: row.cancelled_at ?? null,
  sourceScheduleId:
    row.source_schedule_id === null || row.source_schedule_id === undefined
      ? null
      : String(row.source_schedule_id),
  createdAt: row.created_at,
});

const publishConflictError = (message, conflicts = []) => {
  const error = createHttpError(409, "PUBLISH_CONFLICT", message);
  error.conflicts = conflicts;
  return error;
};

const toExactMicros = (exact, fallback) => {
  const parsed = parseTimestampMicros(exact ?? fallback);
  return parsed;
};

const buildAssignmentRef = (assignment) => ({
  assignmentId: String(assignment.id),
  candidateId: String(assignment.candidate_id),
  interviewerId: String(assignment.interviewer_id),
  roundId: assignment.round_id,
});

const exactToIsoForTimezoneCheck = (exact, fallback, roundUp = false) => {
  const us = toExactMicros(exact, fallback);
  if (us === null) {
    return null;
  }
  const microsPerSec = 1_000_000n;
  const secs = roundUp
    ? (us >= 0n ? (us + microsPerSec - 1n) / microsPerSec : us / microsPerSec)
    : (us >= 0n ? us / microsPerSec : (us - microsPerSec + 1n) / microsPerSec);
  return new Date(Number(secs) * 1000).toISOString();
};

/**
 * Atomically publishes a coordinator-owned draft schedule into confirmed
 * interview_bookings inside one PostgreSQL transaction.
 *
 * Global lock ordering (deadlock-free with Stage 3.2 and Phase 2):
 *   1. events row (FOR NO KEY UPDATE — serializes publishes/drafts without
 *      blocking PostgreSQL FK FOR KEY SHARE checks from Phase 2 bookings)
 *   2. schedules row (FOR UPDATE)
 *   3. distinct candidate advisory locks (sorted ascending, CANDIDATE_LOCK_NAMESPACE)
 *   4. distinct interviewer advisory locks (sorted ascending, INTERVIEWER_LOCK_NAMESPACE)
 *   5. covering interviewer_availability rows (sorted deterministically, FOR UPDATE)
 *   6. assigned rooms (sorted ascending by id, FOR UPDATE, when rooms are assigned)
 *   7. event_working_hours / event_rounds / event_candidates /
 *      event_candidate_availability / users (FOR SHARE)
 */
const publishDraftSchedule = async (pool, { scheduleId, coordinatorId }) => {
  const client = await pool.connect();
  let releaseError;

  try {
    await client.query("BEGIN");

    // 1. Unlocked peek to learn event_id so locks strictly follow events -> schedules.
    const peekResult = await client.query(
      `SELECT s.id, s.event_id
       FROM schedules s
       JOIN events e ON e.id = s.event_id
       WHERE s.id = $1
         AND e.coordinator_id = $2`,
      [scheduleId, coordinatorId]
    );
    if (peekResult.rows.length === 0) {
      throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
    }
    const peekedEventId = String(peekResult.rows[0].event_id);

    // 2. Lock owning event row using FOR NO KEY UPDATE (does not block FK
    //    FOR KEY SHARE checks from Phase 2 confirmBooking/createHold while still
    //    serializing concurrent publishes and draft saves for this event).
    const eventResult = await client.query(
      `SELECT id, time_zone, start_date::text AS start_date,
              end_date::text AS end_date,
              candidate_buffer_minutes, interviewer_buffer_minutes,
              is_active,
              (start_date::timestamp AT TIME ZONE time_zone)::text AS range_start_exact,
              ((end_date + 1)::timestamp AT TIME ZONE time_zone)::text AS range_end_exact
       FROM events
       WHERE id = $1
         AND coordinator_id = $2
       FOR NO KEY UPDATE`,
      [peekedEventId, coordinatorId]
    );
    if (eventResult.rows.length === 0) {
      throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
    }
    const event = eventResult.rows[0];
    if (!event.is_active) {
      throw createHttpError(
        409,
        "EVENT_INACTIVE",
        "Inactive events cannot publish schedules."
      );
    }

    // 3. Lock schedule row and verify event consistency + draft status.
    const scheduleResult = await client.query(
      `SELECT ${SCHEDULE_COLUMNS}
       FROM schedules
       WHERE id = $1
       FOR UPDATE`,
      [scheduleId]
    );
    if (
      scheduleResult.rows.length === 0 ||
      String(scheduleResult.rows[0].event_id) !== String(event.id)
    ) {
      throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
    }
    const schedule = scheduleResult.rows[0];
    if (schedule.status === "published") {
      throw createHttpError(
        409,
        "SCHEDULE_ALREADY_PUBLISHED",
        "This schedule has already been published."
      );
    }
    if (schedule.status !== "draft") {
      throw createHttpError(
        409,
        "SCHEDULE_NOT_PUBLISHABLE",
        `Only draft schedules can be published (current status: ${schedule.status}).`
      );
    }

    // 4. Load draft assignments with exact PostgreSQL microsecond text timestamps.
    const assignmentsResult = await client.query(
      `SELECT id, schedule_id, event_id, round_id, candidate_id, interviewer_id,
              availability_id, room_id, start_time, end_time,
              start_time::text AS start_time_exact,
              end_time::text AS end_time_exact
       FROM schedule_assignments
       WHERE schedule_id = $1
       ORDER BY start_time, candidate_id, round_id, id`,
      [scheduleId]
    );
    if (assignmentsResult.rows.length === 0) {
      throw createHttpError(
        409,
        "SCHEDULE_EMPTY",
        "A schedule with no assignments cannot be published."
      );
    }

    const assignments = assignmentsResult.rows.map((row) => ({
      ...row,
      startExact: row.start_time_exact ?? (row.start_time instanceof Date ? row.start_time.toISOString() : String(row.start_time)),
      endExact: row.end_time_exact ?? (row.end_time instanceof Date ? row.end_time.toISOString() : String(row.end_time)),
      startUs: toExactMicros(row.start_time_exact, row.start_time),
      endUs: toExactMicros(row.end_time_exact, row.end_time),
    }));

    const candidateIds = [
      ...new Set(assignments.map((item) => Number(item.candidate_id))),
    ].sort((a, b) => a - b);
    const interviewerIds = [
      ...new Set(assignments.map((item) => Number(item.interviewer_id))),
    ].sort((a, b) => a - b);

    // 5. Acquire Phase 2 advisory locks in strict global order:
    //    all candidates (ascending) -> all interviewers (ascending).
    for (const candidateId of candidateIds) {
      await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2::text))", [
        CANDIDATE_LOCK_NAMESPACE,
        String(candidateId),
      ]);
    }
    for (const interviewerId of interviewerIds) {
      await client.query("SELECT pg_advisory_xact_lock($1, hashtext($2::text))", [
        INTERVIEWER_LOCK_NAMESPACE,
        String(interviewerId),
      ]);
    }

    // 6. Lock covering interviewer_availability rows FOR UPDATE in deterministic order.
    const conflicts = [];
    const resolvedAvailabilityByAssignmentId = new Map();
    const sortedForLock = [...assignments].sort(compareAvailabilityLockOrder);
    for (const assignment of sortedForLock) {
      if (assignment.startUs === null || assignment.endUs === null || assignment.endUs <= assignment.startUs) {
        conflicts.push({
          ...buildAssignmentRef(assignment),
          code: "INVALID_INTERVAL",
          message: "Assigned interview interval is invalid.",
        });
        continue;
      }

      const availabilityResult = await client.query(
        `SELECT id, interviewer_id, start_time, end_time,
                start_time::text AS start_time_exact,
                end_time::text AS end_time_exact
         FROM interviewer_availability
         WHERE interviewer_id = $1
           AND tstzrange(start_time, end_time, '[)') @> tstzrange($2::timestamptz, $3::timestamptz, '[)')
         ORDER BY id
         FOR UPDATE`,
        [assignment.interviewer_id, assignment.startExact, assignment.endExact]
      );

      if (availabilityResult.rows.length === 0) {
        conflicts.push({
          ...buildAssignmentRef(assignment),
          code: "INTERVIEWER_UNAVAILABLE",
          message: "Assigned interviewer availability no longer covers this interview.",
        });
        continue;
      }
      if (availabilityResult.rows.length > 1) {
        conflicts.push({
          ...buildAssignmentRef(assignment),
          code: "AVAILABILITY_AMBIGUOUS",
          message: "Assigned interviewer availability could not be uniquely resolved.",
        });
        continue;
      }

      const resolved = availabilityResult.rows[0];
      if (
        assignment.availability_id !== null &&
        assignment.availability_id !== undefined &&
        String(resolved.id) !== String(assignment.availability_id)
      ) {
        conflicts.push({
          ...buildAssignmentRef(assignment),
          code: "AVAILABILITY_CHANGED",
          message: "Assigned interviewer availability window has changed.",
        });
        continue;
      }

      resolvedAvailabilityByAssignmentId.set(String(assignment.id), String(resolved.id));
    }

    // 6b. Lock assigned rooms in ascending ID order (after availability locks,
    //     matching Phase 2 createHold lock ordering) and verify they still exist.
    const roomIds = [
      ...new Set(
        assignments
          .filter((item) => item.room_id !== null && item.room_id !== undefined)
          .map((item) => String(item.room_id))
      ),
    ].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));

    const roomNamesById = new Map();
    if (roomIds.length > 0) {
      const roomsResult = await client.query(
        `SELECT id, name
         FROM rooms
         WHERE id = ANY($1::bigint[])
         ORDER BY id ASC
         FOR UPDATE`,
        [roomIds]
      );
      for (const row of roomsResult.rows) {
        roomNamesById.set(String(row.id), row.name);
      }
      for (const assignment of assignments) {
        if (
          assignment.room_id !== null &&
          assignment.room_id !== undefined &&
          !roomNamesById.has(String(assignment.room_id))
        ) {
          conflicts.push({
            ...buildAssignmentRef(assignment),
            roomId: String(assignment.room_id),
            code: "ROOM_NOT_FOUND",
            message: "Assigned room no longer exists.",
          });
        }
      }
    }

    // 7. Capture database clock and load current event/round/enrollment/user state.
    const clockResult = await client.query(
      "SELECT clock_timestamp()::text AS db_now_exact"
    );
    const dbNowUs = parseTimestampMicros(clockResult.rows[0].db_now_exact);

    // Lock existing working hours and rounds FOR SHARE so concurrent updates
    // or deletions cannot invalidate revalidation before commit.
    const hoursResult = await client.query(
      `SELECT day_of_week, start_time::text AS start_time, end_time::text AS end_time
       FROM event_working_hours
       WHERE event_id = $1
       FOR SHARE`,
      [event.id]
    );
    const roundsResult = await client.query(
      `SELECT round_id, round_order, duration_minutes, required_skills
       FROM event_rounds
       WHERE event_id = $1
       FOR SHARE`,
      [event.id]
    );
    const enrollmentsResult = await client.query(
      `SELECT candidate_id
       FROM event_candidates
       WHERE event_id = $1
         AND candidate_id = ANY($2::integer[])
       FOR SHARE`,
      [event.id, candidateIds]
    );
    const candidateAvailabilityResult = await client.query(
      `SELECT candidate_id, start_time, end_time,
              start_time::text AS start_time_exact,
              end_time::text AS end_time_exact
       FROM event_candidate_availability
       WHERE event_id = $1
         AND candidate_id = ANY($2::integer[])
       FOR SHARE`,
      [event.id, candidateIds]
    );
    const interviewersResult = await client.query(
      `SELECT id, name, role, skill_tags
       FROM users
       WHERE id = ANY($1::integer[])
       FOR SHARE`,
      [interviewerIds]
    );
    const interviewerNamesById = new Map(
      interviewersResult.rows.map((row) => [String(row.id), row.name ?? null])
    );

    const workingHours = hoursResult.rows.map((row) => ({
      dayOfWeek: row.day_of_week,
      startTime: row.start_time,
      endTime: row.end_time,
    }));
    const roundsById = new Map(
      roundsResult.rows.map((row) => [
        row.round_id,
        {
          roundId: row.round_id,
          order: Number(row.round_order),
          durationMinutes: Number(row.duration_minutes),
          requiredSkills: Array.isArray(row.required_skills)
            ? [...new Set(row.required_skills.map(normalizeSkill))]
            : [],
        },
      ])
    );
    const enrolledCandidateIds = new Set(
      enrollmentsResult.rows.map((row) => String(row.candidate_id))
    );
    const candidateAvailabilityById = new Map();
    for (const row of candidateAvailabilityResult.rows) {
      const key = String(row.candidate_id);
      const startUs = toExactMicros(row.start_time_exact, row.start_time);
      const endUs = toExactMicros(row.end_time_exact, row.end_time);
      if (startUs === null || endUs === null || endUs <= startUs) {
        continue;
      }
      candidateAvailabilityById.set(key, [
        ...(candidateAvailabilityById.get(key) || []),
        { startUs, endUs },
      ]);
    }
    const interviewersById = new Map(
      interviewersResult.rows.map((row) => [
        String(row.id),
        {
          id: String(row.id),
          role: row.role,
          skills: Array.isArray(row.skill_tags)
            ? new Set(row.skill_tags.map(normalizeSkill))
            : new Set(),
        },
      ])
    );

    const rangeStartUs = parseTimestampMicros(event.range_start_exact);
    const rangeEndUs = parseTimestampMicros(event.range_end_exact);
    const candidateBufferUs = BigInt(event.candidate_buffer_minutes) * MICROS_PER_MINUTE;
    const interviewerBufferUs = BigInt(event.interviewer_buffer_minutes) * MICROS_PER_MINUTE;
    const maxBufferMinutes = Math.max(
      Number(event.candidate_buffer_minutes),
      Number(event.interviewer_buffer_minutes)
    );

    let minStartExact = assignments[0].startExact;
    let minStartUs = assignments[0].startUs;
    let maxEndExact = assignments[0].endExact;
    let maxEndUs = assignments[0].endUs;
    for (const assignment of assignments) {
      if (assignment.startUs !== null && (minStartUs === null || assignment.startUs < minStartUs)) {
        minStartUs = assignment.startUs;
        minStartExact = assignment.startExact;
      }
      if (assignment.endUs !== null && (maxEndUs === null || assignment.endUs > maxEndUs)) {
        maxEndUs = assignment.endUs;
        maxEndExact = assignment.endExact;
      }
    }

    const bookingFilterClause = roomIds.length > 0
      ? `(candidate_id = ANY($1::integer[]) OR interviewer_id = ANY($2::integer[]) OR room_id = ANY($6::bigint[]))`
      : `(candidate_id = ANY($1::integer[]) OR interviewer_id = ANY($2::integer[]))`;
    const bookingParams = roomIds.length > 0
      ? [candidateIds, interviewerIds, minStartExact, maxEndExact, maxBufferMinutes, roomIds]
      : [candidateIds, interviewerIds, minStartExact, maxEndExact, maxBufferMinutes];

    const existingBookingsResult = await client.query(
      `SELECT id, candidate_id, interviewer_id, room_id, event_id, round_id,
              start_time, end_time,
              start_time::text AS start_time_exact,
              end_time::text AS end_time_exact
       FROM interview_bookings
       WHERE status = 'confirmed'
         AND ${bookingFilterClause}
         AND end_time > ($3::timestamptz - ($5::integer * INTERVAL '1 minute'))
         AND start_time < ($4::timestamptz + ($5::integer * INTERVAL '1 minute'))`,
      bookingParams
    );
    const activeHoldsResult = await client.query(
      `SELECT id, candidate_id, interviewer_id, room_id, event_id, round_id,
              start_time, end_time,
              start_time::text AS start_time_exact,
              end_time::text AS end_time_exact
       FROM availability_holds
       WHERE expires_at > clock_timestamp()
         AND ${bookingFilterClause}
         AND end_time > ($3::timestamptz - ($5::integer * INTERVAL '1 minute'))
         AND start_time < ($4::timestamptz + ($5::integer * INTERVAL '1 minute'))`,
      bookingParams
    );

    const existingBookings = existingBookingsResult.rows.map((row) => ({
      ...row,
      startUs: toExactMicros(row.start_time_exact, row.start_time),
      endUs: toExactMicros(row.end_time_exact, row.end_time),
    }));
    const activeHolds = activeHoldsResult.rows.map((row) => ({
      ...row,
      startUs: toExactMicros(row.start_time_exact, row.start_time),
      endUs: toExactMicros(row.end_time_exact, row.end_time),
    }));

    const duplicateRoundResult = await client.query(
      `SELECT candidate_id, round_id
       FROM interview_bookings
       WHERE event_id = $1
         AND candidate_id = ANY($2::integer[])
         AND status = 'confirmed'`,
      [event.id, candidateIds]
    );
    const existingEventCandidateRounds = new Set(
      duplicateRoundResult.rows.map((row) => `${row.candidate_id}:${row.round_id}`)
    );

    // 8. Revalidate every assignment against live DB state.
    const tzRequest = {
      timeZone: event.time_zone,
      dateRange: {
        startDate: event.start_date,
        endDate: event.end_date,
      },
      workingHours,
    };

    const validByCandidate = new Map();
    const validByInterviewer = new Map();
    const validByRoom = new Map();

    for (const assignment of assignments) {
      const ref = buildAssignmentRef(assignment);
      const { startUs, endUs } = assignment;
      if (startUs === null || endUs === null || endUs <= startUs) {
        continue;
      }

      if (dbNowUs === null || startUs <= dbNowUs) {
        conflicts.push({
          ...ref,
          code: "PAST_ASSIGNMENT",
          message: "Assigned interview start time is no longer in the future.",
        });
      }

      if (
        rangeStartUs === null ||
        rangeEndUs === null ||
        startUs < rangeStartUs ||
        endUs > rangeEndUs
      ) {
        conflicts.push({
          ...ref,
          code: "OUTSIDE_EVENT_RANGE",
          message: "Assigned interview falls outside the event date range.",
        });
      }

      const startIso = exactToIsoForTimezoneCheck(assignment.startExact, assignment.start_time, false);
      const endIso = exactToIsoForTimezoneCheck(assignment.endExact, assignment.end_time, true);
      if (
        workingHours.length === 0 ||
        !startIso ||
        !endIso ||
        !isWithinWorkingHours({ startTime: startIso, endTime: endIso }, tzRequest)
      ) {
        conflicts.push({
          ...ref,
          code: "OUTSIDE_WORKING_HOURS",
          message: "Assigned interview falls outside the event working hours.",
        });
      }

      if (!enrolledCandidateIds.has(String(assignment.candidate_id))) {
        conflicts.push({
          ...ref,
          code: "CANDIDATE_NOT_ENROLLED",
          message: "Candidate is no longer enrolled in this event.",
        });
      }

      const candidateWindows =
        candidateAvailabilityById.get(String(assignment.candidate_id)) || [];
      if (
        !candidateWindows.some(
          (window) => window.startUs <= startUs && window.endUs >= endUs
        )
      ) {
        conflicts.push({
          ...ref,
          code: "CANDIDATE_UNAVAILABLE",
          message: "Candidate availability no longer covers this interview.",
        });
      }

      const round = roundsById.get(assignment.round_id);
      if (!round) {
        conflicts.push({
          ...ref,
          code: "ROUND_NOT_FOUND",
          message: "Interview round no longer exists for this event.",
        });
      } else {
        const expectedDurationUs = BigInt(round.durationMinutes) * MICROS_PER_MINUTE;
        if (endUs - startUs !== expectedDurationUs) {
          conflicts.push({
            ...ref,
            code: "DURATION_MISMATCH",
            message: "Assigned interview duration no longer matches the round duration.",
          });
        }
      }

      const interviewer = interviewersById.get(String(assignment.interviewer_id));
      if (!interviewer || interviewer.role !== "interviewer") {
        conflicts.push({
          ...ref,
          code: "INTERVIEWER_INVALID",
          message: "Assigned interviewer is no longer valid.",
        });
      } else if (
        round &&
        round.requiredSkills.some((skill) => !interviewer.skills.has(skill))
      ) {
        conflicts.push({
          ...ref,
          code: "MISSING_REQUIRED_SKILLS",
          message: "Assigned interviewer no longer satisfies the round's required skills.",
        });
      }

      if (existingEventCandidateRounds.has(`${assignment.candidate_id}:${assignment.round_id}`)) {
        conflicts.push({
          ...ref,
          code: "DUPLICATE_ROUND_BOOKING",
          message: "Candidate already has a confirmed booking for this event round.",
        });
      }

      for (const booking of existingBookings) {
        if (booking.startUs === null || booking.endUs === null) {
          continue;
        }
        if (String(booking.candidate_id) === String(assignment.candidate_id)) {
          if (
            startUs < booking.endUs + candidateBufferUs &&
            endUs + candidateBufferUs > booking.startUs
          ) {
            conflicts.push({
              ...ref,
              code: "CANDIDATE_BOOKING_CONFLICT",
              message: "Candidate has a conflicting confirmed booking or buffer.",
            });
          }
        }
        if (String(booking.interviewer_id) === String(assignment.interviewer_id)) {
          if (
            startUs < booking.endUs + interviewerBufferUs &&
            endUs + interviewerBufferUs > booking.startUs
          ) {
            conflicts.push({
              ...ref,
              code: "INTERVIEWER_BOOKING_CONFLICT",
              message: "Interviewer has a conflicting confirmed booking or buffer.",
            });
          }
        }
        if (
          assignment.room_id !== null &&
          assignment.room_id !== undefined &&
          booking.room_id !== null &&
          booking.room_id !== undefined &&
          String(booking.room_id) === String(assignment.room_id) &&
          startUs < booking.endUs &&
          endUs > booking.startUs
        ) {
          conflicts.push({
            ...ref,
            code: "ROOM_BOOKING_CONFLICT",
            message: "Room has a conflicting confirmed booking.",
          });
        }
      }

      for (const hold of activeHolds) {
        if (hold.startUs === null || hold.endUs === null) {
          continue;
        }
        if (String(hold.candidate_id) === String(assignment.candidate_id)) {
          if (
            startUs < hold.endUs + candidateBufferUs &&
            endUs + candidateBufferUs > hold.startUs
          ) {
            conflicts.push({
              ...ref,
              code: "CANDIDATE_HOLD_CONFLICT",
              message: "Candidate has a conflicting active hold or buffer.",
            });
          }
        }
        if (String(hold.interviewer_id) === String(assignment.interviewer_id)) {
          if (
            startUs < hold.endUs + interviewerBufferUs &&
            endUs + interviewerBufferUs > hold.startUs
          ) {
            conflicts.push({
              ...ref,
              code: "INTERVIEWER_HOLD_CONFLICT",
              message: "Interviewer has a conflicting active hold or buffer.",
            });
          }
        }
        if (
          assignment.room_id !== null &&
          assignment.room_id !== undefined &&
          hold.room_id !== null &&
          hold.room_id !== undefined &&
          String(hold.room_id) === String(assignment.room_id) &&
          startUs < hold.endUs &&
          endUs > hold.startUs
        ) {
          conflicts.push({
            ...ref,
            code: "ROOM_HOLD_CONFLICT",
            message: "Room has a conflicting active hold.",
          });
        }
      }

      if (
        assignment.room_id !== null &&
        assignment.room_id !== undefined
      ) {
        const roomKey = String(assignment.room_id);
        validByRoom.set(roomKey, [...(validByRoom.get(roomKey) || []), assignment]);
      }

      if (round) {
        const entry = { ...assignment, roundOrder: round.order };
        const candKey = String(assignment.candidate_id);
        const intKey = String(assignment.interviewer_id);
        validByCandidate.set(candKey, [...(validByCandidate.get(candKey) || []), entry]);
        validByInterviewer.set(intKey, [...(validByInterviewer.get(intKey) || []), entry]);
      }
    }

    // Intra-schedule round ordering & candidate buffer check.
    for (const items of validByCandidate.values()) {
      items.sort((a, b) => a.roundOrder - b.roundOrder);
      for (let i = 1; i < items.length; i += 1) {
        const prev = items[i - 1];
        const curr = items[i];
        if (
          curr.roundOrder <= prev.roundOrder ||
          curr.startUs < prev.endUs + candidateBufferUs
        ) {
          conflicts.push({
            ...buildAssignmentRef(curr),
            code: "CANDIDATE_ORDER_OR_BUFFER_CONFLICT",
            message: "Candidate rounds violate current round ordering or buffer requirements.",
          });
        }
      }
    }

    // Intra-schedule interviewer buffer check.
    for (const items of validByInterviewer.values()) {
      items.sort((a, b) => (a.startUs < b.startUs ? -1 : a.startUs > b.startUs ? 1 : 0));
      for (let i = 1; i < items.length; i += 1) {
        const prev = items[i - 1];
        const curr = items[i];
        if (curr.startUs < prev.endUs + interviewerBufferUs) {
          conflicts.push({
            ...buildAssignmentRef(curr),
            code: "INTERVIEWER_BUFFER_CONFLICT",
            message: "Interviewer assignments violate current buffer requirements.",
          });
        }
      }
    }

    // Intra-schedule room overlap check.
    for (const items of validByRoom.values()) {
      items.sort((a, b) => (a.startUs < b.startUs ? -1 : a.startUs > b.startUs ? 1 : 0));
      for (let i = 1; i < items.length; i += 1) {
        const prev = items[i - 1];
        const curr = items[i];
        if (curr.startUs < prev.endUs) {
          conflicts.push({
            ...buildAssignmentRef(curr),
            code: "ROOM_OVERLAP_CONFLICT",
            message: "Schedule contains overlapping assignments for the same room.",
          });
        }
      }
    }

    if (conflicts.length > 0) {
      const seenConflictKeys = new Set();
      const uniqueConflicts = conflicts.filter((item) => {
        const key = `${item.assignmentId || ""}:${item.code}`;
        if (seenConflictKeys.has(key)) {
          return false;
        }
        seenConflictKeys.add(key);
        return true;
      });
      throw publishConflictError(
        "Schedule draft is no longer valid and could not be published.",
        uniqueConflicts
      );
    }

    // 9. Insert all confirmed interview_bookings linked via source_schedule_id
    //    and create booking_confirmed notifications inside the same transaction.
    const bookings = [];
    for (const assignment of assignments) {
      const availabilityId = resolvedAvailabilityByAssignmentId.get(String(assignment.id));
      const roomId =
        assignment.room_id === null || assignment.room_id === undefined
          ? null
          : String(assignment.room_id);
      const roomName = roomId !== null ? (roomNamesById.get(roomId) ?? null) : null;
      const inserted = await client.query(
        `INSERT INTO interview_bookings
           (availability_id, interviewer_id, candidate_id, start_time, end_time,
            event_id, round_id, room_id, status, source_schedule_id)
         VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6, $7, $8, 'confirmed', $9)
         RETURNING id, availability_id, interviewer_id, candidate_id,
                   start_time, end_time, event_id, round_id, room_id, status,
                   cancelled_at, source_schedule_id, created_at`,
        [
          availabilityId,
          assignment.interviewer_id,
          assignment.candidate_id,
          assignment.startExact,
          assignment.endExact,
          event.id,
          assignment.round_id,
          roomId,
          schedule.id,
        ]
      );
      bookings.push(
        mapPublishedBooking(
          inserted.rows[0],
          roomName,
          interviewerNamesById.get(String(assignment.interviewer_id)) ?? null
        )
      );

      const roundLabel = assignment.round_id ? ` (${assignment.round_id})` : "";
      const roomLabel = roomName ? ` in ${roomName}` : "";
      await createNotification(client, {
        userId: Number(assignment.candidate_id),
        type: "booking_confirmed",
        title: "Interview confirmed",
        message: `Your interview${roundLabel} is confirmed${roomLabel}.`,
        eventId: event.id,
      });
      await createNotification(client, {
        userId: Number(assignment.interviewer_id),
        type: "booking_confirmed",
        title: "New interview booked",
        message: `An interview${roundLabel} was booked with you${roomLabel}.`,
        eventId: event.id,
      });
    }

    // 10. Transition schedule to published (migration 005 trigger enforces immutability).
    const publishedResult = await client.query(
      `UPDATE schedules
       SET status = 'published',
           published_at = clock_timestamp(),
           published_by = $2
       WHERE id = $1
         AND event_id = $3
         AND status = 'draft'
       RETURNING ${SCHEDULE_COLUMNS}`,
      [schedule.id, coordinatorId, event.id]
    );
    if (publishedResult.rows.length !== 1) {
      throw createHttpError(
        409,
        "SCHEDULE_NOT_PUBLISHABLE",
        "Schedule could not be transitioned to published."
      );
    }

    await client.query("COMMIT");
    return {
      schedule: mapScheduleMetadata(publishedResult.rows[0]),
      bookings,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }

    if (error.code === "23P01") {
      if (error.constraint === "interview_bookings_no_room_overlap") {
        throw publishConflictError(
          "One or more assignments overlap an existing confirmed room booking.",
          [{ code: "ROOM_BOOKING_CONFLICT", message: "An interview interval overlaps an existing room booking." }]
        );
      }
      if (error.constraint === "interview_bookings_interviewer_no_overlap") {
        throw publishConflictError(
          "One or more assignments overlap an interviewer's existing confirmed booking.",
          [{ code: "INTERVIEWER_BOOKING_CONFLICT", message: "An interview interval overlaps an interviewer's confirmed booking." }]
        );
      }
      if (error.constraint === "interview_bookings_candidate_no_overlap") {
        throw publishConflictError(
          "One or more assignments overlap a candidate's existing confirmed booking.",
          [{ code: "CANDIDATE_BOOKING_CONFLICT", message: "An interview interval overlaps a candidate's confirmed booking." }]
        );
      }
      throw publishConflictError(
        "One or more assignments overlap an existing confirmed booking.",
        [{ code: "BOOKING_OVERLAP_CONFLICT", message: "An interview interval overlaps an existing booking." }]
      );
    }
    if (error.code === "23505") {
      if (error.constraint === "interview_bookings_event_candidate_round_key") {
        throw publishConflictError(
          "One or more candidates already have a confirmed booking for an assigned round.",
          [{ code: "DUPLICATE_ROUND_BOOKING", message: "Candidate already has a confirmed booking for this round." }]
        );
      }
      throw createHttpError(
        409,
        "PUBLISH_CONFLICT",
        "Publishing conflicted with an existing record."
      );
    }
    if (error.code === "23514") {
      throw createHttpError(
        409,
        "PUBLISH_CONFLICT",
        "Schedule publishing violated a database constraint."
      );
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
};

module.exports = { publishDraftSchedule };
