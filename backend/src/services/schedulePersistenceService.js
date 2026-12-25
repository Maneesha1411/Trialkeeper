const { isValidPositiveBigInt } = require("../utils/validators");

const createHttpError = (statusCode, code, message, path) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = code;
  if (path) {
    error.path = path;
  }
  return error;
};

const compareAssignmentLockOrder = (left, right) => {
  const interviewerDiff = Number(left.interviewerId) - Number(right.interviewerId);
  if (interviewerDiff !== 0) {
    return interviewerDiff;
  }
  const startDiff = Date.parse(left.startTime) - Date.parse(right.startTime);
  if (startDiff !== 0) {
    return startDiff;
  }
  const endDiff = Date.parse(left.endTime) - Date.parse(right.endTime);
  if (endDiff !== 0) {
    return endDiff;
  }
  return String(left.candidateId).localeCompare(String(right.candidateId)) ||
    String(left.roundId).localeCompare(String(right.roundId));
};

const mapScheduleMetadata = (row) => ({
  id: String(row.id),
  eventId: String(row.event_id),
  version: Number(row.version),
  status: row.status,
  solverStatus: row.solver_status,
  message: row.message,
  createdBy: row.created_by,
  publishedBy: row.published_by ?? null,
  publishedAt: row.published_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapAssignment = (
  row,
  roomNameOverride = undefined,
  interviewerNameOverride = undefined
) => ({
  id: String(row.id),
  scheduleId: String(row.schedule_id),
  eventId: String(row.event_id),
  roundId: row.round_id,
  candidateId: String(row.candidate_id),
  interviewerId: String(row.interviewer_id),
  interviewerName:
    interviewerNameOverride !== undefined
      ? interviewerNameOverride
      : (row.interviewer_name ?? null),
  availabilityId: row.availability_id === null || row.availability_id === undefined
    ? null
    : String(row.availability_id),
  roomId: row.room_id === null || row.room_id === undefined
    ? null
    : String(row.room_id),
  roomName: roomNameOverride !== undefined ? roomNameOverride : (row.room_name ?? null),
  startTime: row.start_time,
  endTime: row.end_time,
  createdAt: row.created_at,
});

const mapUnscheduled = (row) => ({
  id: String(row.id),
  scheduleId: String(row.schedule_id),
  eventId: String(row.event_id),
  candidateId: String(row.candidate_id),
  roundId: row.round_id,
  reasonCode: row.reason_code,
  message: row.message,
  createdAt: row.created_at,
});

const SCHEDULE_COLUMNS = `id, event_id, created_by, status, solver_status, message,
  version, published_at, published_by, created_at, updated_at`;

const loadScheduleChildren = async (db, scheduleId) => {
  const [assignmentsResult, unscheduledResult] = await Promise.all([
    db.query(
      `SELECT sa.id, sa.schedule_id, sa.event_id, sa.round_id, sa.candidate_id,
              sa.interviewer_id, u.name AS interviewer_name,
              sa.availability_id, sa.room_id, r.name AS room_name,
              sa.start_time, sa.end_time, sa.created_at
       FROM schedule_assignments sa
       LEFT JOIN users u ON u.id = sa.interviewer_id
       LEFT JOIN rooms r ON r.id = sa.room_id
       WHERE sa.schedule_id = $1
       ORDER BY sa.start_time, sa.candidate_id, sa.round_id, sa.id`,
      [scheduleId]
    ),
    db.query(
      `SELECT id, schedule_id, event_id, candidate_id, round_id,
              reason_code, message, created_at
       FROM schedule_unscheduled
       WHERE schedule_id = $1
       ORDER BY candidate_id, round_id, id`,
      [scheduleId]
    ),
  ]);

  return {
    assignments: assignmentsResult.rows.map((row) => mapAssignment(row)),
    unscheduled: unscheduledResult.rows.map(mapUnscheduled),
  };
};

const persistDraftSchedule = async (
  pool,
  { eventId, coordinatorId, response, allowedRoomIds = null }
) => {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");

    // Lock order: events -> schedules -> interviewer_availability.
    // 1. Lock the active, coordinator-owned event row first using FOR NO KEY UPDATE
    //    so concurrent draft saves serialize version allocation without blocking
    //    PostgreSQL FK FOR KEY SHARE checks from Phase 2 booking transactions
    //    (preventing events FOR UPDATE <-> advisory lock <-> FK FOR KEY SHARE deadlocks).
    const eventResult = await client.query(
      `SELECT id
       FROM events
       WHERE id = $1
         AND coordinator_id = $2
         AND is_active = TRUE
       FOR NO KEY UPDATE`,
      [eventId, coordinatorId]
    );
    if (eventResult.rows.length === 0) {
      throw createHttpError(404, "EVENT_NOT_FOUND", "Event not found.", "eventId");
    }

    // 2. Allocate next version while holding the event row lock.
    const versionResult = await client.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
       FROM schedules
       WHERE event_id = $1`,
      [eventId]
    );
    const nextVersion = Number(versionResult.rows[0].next_version);

    // 3. Insert the parent schedule row as a draft before inserting child records.
    const scheduleResult = await client.query(
      `INSERT INTO schedules
         (event_id, created_by, status, solver_status, message, version)
       VALUES ($1, $2, 'draft', $3, $4, $5)
       RETURNING ${SCHEDULE_COLUMNS}`,
      [eventId, coordinatorId, response.status, response.message, nextVersion]
    );
    const savedSchedule = mapScheduleMetadata(scheduleResult.rows[0]);

    // 4. Validate room IDs against the event's scheduling context, resolve and
    //    lock covering interviewer_availability rows, and then lock referenced
    //    rooms in ascending ID order (matching createHold/publishDraftSchedule).
    const sortedAssignments = [...response.schedule].sort(compareAssignmentLockOrder);
    const allowedRoomSet = Array.isArray(allowedRoomIds)
      ? new Set(allowedRoomIds.map((id) => String(id)))
      : null;
    const requestedRoomIds = new Set();

    for (const assignment of sortedAssignments) {
      if (assignment.roomId === undefined || assignment.roomId === null) {
        continue;
      }
      const normalizedRoomId = String(assignment.roomId);
      if (!isValidPositiveBigInt(normalizedRoomId)) {
        throw createHttpError(
          409,
          "ROOM_CONFLICT",
          "Assigned room is invalid or no longer configured.",
          "schedule"
        );
      }
      if (allowedRoomSet !== null && !allowedRoomSet.has(normalizedRoomId)) {
        throw createHttpError(
          409,
          "ROOM_CONFLICT",
          "Assigned room is not configured for this scheduling context.",
          "schedule"
        );
      }
      requestedRoomIds.add(normalizedRoomId);
    }

    const resolvedAssignments = [];
    for (const assignment of sortedAssignments) {
      const availabilityResult = await client.query(
        `SELECT id
         FROM interviewer_availability
         WHERE interviewer_id = $1
           AND tstzrange(start_time, end_time, '[)') @> tstzrange($2::timestamptz, $3::timestamptz, '[)')
         ORDER BY id
         FOR SHARE`,
        [assignment.interviewerId, assignment.startTime, assignment.endTime]
      );

      if (availabilityResult.rows.length === 0) {
        throw createHttpError(
          409,
          "AVAILABILITY_CONFLICT",
          "Assigned interviewer availability is no longer available.",
          "schedule"
        );
      }
      if (availabilityResult.rows.length > 1) {
        throw createHttpError(
          409,
          "AVAILABILITY_CONFLICT",
          "Assigned interviewer availability could not be uniquely resolved.",
          "schedule"
        );
      }

      resolvedAssignments.push({
        assignment,
        availabilityId: String(availabilityResult.rows[0].id),
        roomId:
          assignment.roomId === undefined || assignment.roomId === null
            ? null
            : String(assignment.roomId),
      });
    }

    if (requestedRoomIds.size > 0) {
      const sortedRoomIds = [...requestedRoomIds].sort((a, b) =>
        BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0
      );
      const roomCheckResult = await client.query(
        `SELECT id
         FROM rooms
         WHERE id = ANY($1::bigint[])
         ORDER BY id
         FOR SHARE`,
        [sortedRoomIds]
      );
      if (roomCheckResult.rows.length !== sortedRoomIds.length) {
        throw createHttpError(
          409,
          "ROOM_CONFLICT",
          "Assigned room is no longer available.",
          "schedule"
        );
      }
    }

    // 5. Insert assignments and unscheduled rows inside the same transaction.
    for (const { assignment, availabilityId, roomId } of resolvedAssignments) {
      await client.query(
        `INSERT INTO schedule_assignments
           (schedule_id, event_id, round_id, candidate_id, interviewer_id,
            availability_id, room_id, start_time, end_time)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz)`,
        [
          savedSchedule.id,
          eventId,
          assignment.roundId,
          assignment.candidateId,
          assignment.interviewerId,
          availabilityId,
          roomId,
          assignment.startTime,
          assignment.endTime,
        ]
      );
    }

    for (const item of response.unscheduled) {
      await client.query(
        `INSERT INTO schedule_unscheduled
           (schedule_id, event_id, candidate_id, round_id, reason_code, message)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          savedSchedule.id,
          eventId,
          item.candidateId,
          item.roundId,
          item.reasonCode,
          item.message,
        ]
      );
    }

    await client.query("COMMIT");
    return savedSchedule;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      // Passing the rollback error to pg-pool's client.release(err) destroys
      // the damaged connection instead of returning it to the pool as healthy,
      // while preserving the original error thrown to the caller.
      releaseError = rollbackError;
    }

    if (error.code === "23505") {
      if (error.constraint === "schedules_event_version_key") {
        throw createHttpError(
          409,
          "SCHEDULE_VERSION_CONFLICT",
          "A concurrent schedule draft conflicted with this version. Please retry."
        );
      }
      if (
        error.constraint === "schedule_assignments_candidate_round_key" ||
        error.constraint === "schedule_unscheduled_candidate_round_key"
      ) {
        throw createHttpError(
          409,
          "SCHEDULE_DUPLICATE_ENTRY",
          "Schedule contains duplicate candidate-round entries."
        );
      }
      throw createHttpError(
        409,
        "SCHEDULE_CONFLICT",
        "The schedule conflicts with an existing record."
      );
    }
    if (error.code === "23503" && error.constraint === "schedule_assignments_room_id_fkey") {
      throw createHttpError(
        409,
        "ROOM_CONFLICT",
        "Assigned room is no longer available.",
        "schedule"
      );
    }
    if (error.code === "23P01") {
      if (error.constraint === "schedule_assignments_room_no_overlap") {
        throw createHttpError(
          409,
          "SCHEDULE_OVERLAP_CONFLICT",
          "Schedule contains overlapping room assignments."
        );
      }
      throw createHttpError(
        409,
        "SCHEDULE_OVERLAP_CONFLICT",
        "Schedule contains overlapping interview assignments."
      );
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
};

const getLatestDraftForEvent = async (pool, { eventId, coordinatorId }) => {
  const eventResult = await pool.query(
    "SELECT id FROM events WHERE id = $1 AND coordinator_id = $2",
    [eventId, coordinatorId]
  );
  if (eventResult.rows.length === 0) {
    throw createHttpError(404, "EVENT_NOT_FOUND", "Event not found.", "eventId");
  }

  const scheduleResult = await pool.query(
    `SELECT ${SCHEDULE_COLUMNS}
     FROM schedules
     WHERE event_id = $1
       AND status = 'draft'
     ORDER BY version DESC
     LIMIT 1`,
    [eventId]
  );
  if (scheduleResult.rows.length === 0) {
    throw createHttpError(
      404,
      "DRAFT_NOT_FOUND",
      "No draft schedule found for this event."
    );
  }

  const metadata = mapScheduleMetadata(scheduleResult.rows[0]);
  const children = await loadScheduleChildren(pool, metadata.id);
  return { ...metadata, ...children };
};

const getScheduleByIdForCoordinator = async (
  pool,
  { scheduleId, coordinatorId }
) => {
  const scheduleResult = await pool.query(
    `SELECT s.id, s.event_id, s.created_by, s.status, s.solver_status, s.message,
            s.version, s.published_at, s.published_by, s.created_at, s.updated_at
     FROM schedules s
     JOIN events e ON e.id = s.event_id
     WHERE s.id = $1
       AND e.coordinator_id = $2`,
    [scheduleId, coordinatorId]
  );
  if (scheduleResult.rows.length === 0) {
    throw createHttpError(
      404,
      "SCHEDULE_NOT_FOUND",
      "Schedule not found."
    );
  }

  const metadata = mapScheduleMetadata(scheduleResult.rows[0]);
  const children = await loadScheduleChildren(pool, metadata.id);
  return { ...metadata, ...children };
};

const listSchedulesForEvent = async (pool, { eventId, coordinatorId }) => {
  const eventResult = await pool.query(
    "SELECT id FROM events WHERE id = $1 AND coordinator_id = $2",
    [eventId, coordinatorId]
  );
  if (eventResult.rows.length === 0) {
    throw createHttpError(404, "EVENT_NOT_FOUND", "Event not found.", "eventId");
  }

  const result = await pool.query(
    `SELECT ${SCHEDULE_COLUMNS}
     FROM schedules
     WHERE event_id = $1
     ORDER BY version DESC`,
    [eventId]
  );
  return result.rows.map(mapScheduleMetadata);
};

const discardDraftSchedule = async (pool, { scheduleId, coordinatorId }) => {
  try {
    const updatedResult = await pool.query(
      `UPDATE schedules s
       SET status = 'discarded'
       FROM events e
       WHERE s.id = $1
         AND e.id = s.event_id
         AND e.coordinator_id = $2
         AND s.status = 'draft'
       RETURNING s.id, s.event_id, s.created_by, s.status, s.solver_status,
                 s.message, s.version, s.published_at, s.published_by,
                 s.created_at, s.updated_at`,
      [scheduleId, coordinatorId]
    );

    if (updatedResult.rows.length > 0) {
      return mapScheduleMetadata(updatedResult.rows[0]);
    }

    const existingResult = await pool.query(
      `SELECT s.status
       FROM schedules s
       JOIN events e ON e.id = s.event_id
       WHERE s.id = $1
         AND e.coordinator_id = $2`,
      [scheduleId, coordinatorId]
    );
    if (existingResult.rows.length === 0) {
      throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
    }

    throw createHttpError(
      409,
      "SCHEDULE_NOT_DISCARDABLE",
      `Only draft schedules can be discarded (current status: ${existingResult.rows[0].status}).`
    );
  } catch (error) {
    if (error.code === "23514") {
      throw createHttpError(
        409,
        "SCHEDULE_NOT_DISCARDABLE",
        "Only draft schedules can be discarded."
      );
    }
    throw error;
  }
};

const listAvailableRoomsForAssignment = async (
  pool,
  { scheduleId, assignmentId, coordinatorId }
) => {
  const scheduleResult = await pool.query(
    `SELECT s.id, s.status
     FROM schedules s
     JOIN events e ON e.id = s.event_id
     WHERE s.id = $1
       AND e.coordinator_id = $2`,
    [scheduleId, coordinatorId]
  );
  if (scheduleResult.rows.length === 0) {
    throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
  }
  const schedule = scheduleResult.rows[0];
  if (schedule.status !== "draft") {
    throw createHttpError(
      409,
      "SCHEDULE_NOT_EDITABLE",
      `Only draft schedule assignments can be edited (current status: ${schedule.status}).`
    );
  }

  const assignmentResult = await pool.query(
    `SELECT id, room_id, start_time, end_time,
            start_time::text AS start_time_exact,
            end_time::text AS end_time_exact
     FROM schedule_assignments
     WHERE id = $1
       AND schedule_id = $2`,
    [assignmentId, scheduleId]
  );
  if (assignmentResult.rows.length === 0) {
    throw createHttpError(404, "ASSIGNMENT_NOT_FOUND", "Schedule assignment not found.");
  }

  const assignment = assignmentResult.rows[0];
  const startExact = assignment.start_time_exact ?? assignment.start_time;
  const endExact = assignment.end_time_exact ?? assignment.end_time;

  const roomsResult = await pool.query(
    `SELECT r.id, r.name, r.location, r.capacity
     FROM rooms r
     WHERE NOT EXISTS (
       SELECT 1
       FROM schedule_assignments sa
       WHERE sa.schedule_id = $1
         AND sa.id <> $2
         AND sa.room_id = r.id
         AND tstzrange(sa.start_time, sa.end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')
     )
       AND NOT EXISTS (
         SELECT 1
         FROM interview_bookings b
         WHERE b.status = 'confirmed'
           AND b.room_id = r.id
           AND tstzrange(b.start_time, b.end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       )
       AND NOT EXISTS (
         SELECT 1
         FROM availability_holds h
         WHERE h.expires_at > clock_timestamp()
           AND h.room_id = r.id
           AND tstzrange(h.start_time, h.end_time, '[)') && tstzrange($3::timestamptz, $4::timestamptz, '[)')
       )
     ORDER BY LOWER(r.name) ASC, r.id ASC`,
    [scheduleId, assignmentId, startExact, endExact]
  );

  return {
    scheduleId: String(scheduleId),
    assignmentId: String(assignmentId),
    currentRoomId:
      assignment.room_id === null || assignment.room_id === undefined
        ? null
        : String(assignment.room_id),
    rooms: roomsResult.rows.map((row) => ({
      id: String(row.id),
      name: row.name,
      location: row.location ?? "",
      capacity: Number(row.capacity),
    })),
  };
};

const updateDraftAssignmentRoom = async (
  pool,
  { scheduleId, assignmentId, coordinatorId, roomId }
) => {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN");

    const scheduleResult = await client.query(
      `SELECT s.id, s.status
       FROM schedules s
       JOIN events e ON e.id = s.event_id
       WHERE s.id = $1
         AND e.coordinator_id = $2
       FOR UPDATE OF s`,
      [scheduleId, coordinatorId]
    );
    if (scheduleResult.rows.length === 0) {
      throw createHttpError(404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
    }
    const schedule = scheduleResult.rows[0];
    if (schedule.status !== "draft") {
      throw createHttpError(
        409,
        "SCHEDULE_NOT_EDITABLE",
        `Only draft schedule assignments can be edited (current status: ${schedule.status}).`
      );
    }

    const assignmentResult = await client.query(
      `SELECT sa.id, sa.schedule_id, sa.event_id, sa.round_id, sa.candidate_id,
              sa.interviewer_id, u.name AS interviewer_name,
              sa.availability_id, sa.room_id, sa.start_time, sa.end_time,
              sa.start_time::text AS start_time_exact,
              sa.end_time::text AS end_time_exact
       FROM schedule_assignments sa
       LEFT JOIN users u ON u.id = sa.interviewer_id
       WHERE sa.id = $1
         AND sa.schedule_id = $2
       FOR UPDATE OF sa`,
      [assignmentId, scheduleId]
    );
    if (assignmentResult.rows.length === 0) {
      throw createHttpError(404, "ASSIGNMENT_NOT_FOUND", "Schedule assignment not found.");
    }
    const assignment = assignmentResult.rows[0];
    const resolvedInterviewerName = assignment.interviewer_name ?? null;
    const startExact = assignment.start_time_exact ?? assignment.start_time;
    const endExact = assignment.end_time_exact ?? assignment.end_time;

    let resolvedRoomName = null;
    if (roomId !== null) {
      const roomResult = await client.query(
        `SELECT id, name
         FROM rooms
         WHERE id = $1
         FOR SHARE`,
        [roomId]
      );
      if (roomResult.rows.length === 0) {
        throw createHttpError(404, "ROOM_NOT_FOUND", "Room not found.");
      }
      resolvedRoomName = roomResult.rows[0].name;

      const conflictResult = await client.query(
        `SELECT 1
         FROM schedule_assignments sa
         WHERE sa.schedule_id = $1
           AND sa.id <> $2
           AND sa.room_id = $3
           AND tstzrange(sa.start_time, sa.end_time, '[)') && tstzrange($4::timestamptz, $5::timestamptz, '[)')
         UNION ALL
         SELECT 1
         FROM interview_bookings b
         WHERE b.status = 'confirmed'
           AND b.room_id = $3
           AND tstzrange(b.start_time, b.end_time, '[)') && tstzrange($4::timestamptz, $5::timestamptz, '[)')
         UNION ALL
         SELECT 1
         FROM availability_holds h
         WHERE h.expires_at > clock_timestamp()
           AND h.room_id = $3
           AND tstzrange(h.start_time, h.end_time, '[)') && tstzrange($4::timestamptz, $5::timestamptz, '[)')
         LIMIT 1`,
        [scheduleId, assignmentId, roomId, startExact, endExact]
      );
      if (conflictResult.rows.length > 0) {
        throw createHttpError(
          409,
          "ROOM_CONFLICT",
          "Selected room is not available for this interview interval."
        );
      }
    }

    const updatedResult = await client.query(
      `UPDATE schedule_assignments
       SET room_id = $1
       WHERE id = $2
         AND schedule_id = $3
       RETURNING id, schedule_id, event_id, round_id, candidate_id,
                 interviewer_id, availability_id, room_id, start_time, end_time, created_at`,
      [roomId, assignmentId, scheduleId]
    );

    await client.query("COMMIT");
    return mapAssignment(
      updatedResult.rows[0],
      resolvedRoomName,
      resolvedInterviewerName
    );
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      releaseError = rollbackError;
    }

    if (error.code === "23P01" && error.constraint === "schedule_assignments_room_no_overlap") {
      throw createHttpError(
        409,
        "ROOM_CONFLICT",
        "Selected room overlaps another assignment in this schedule."
      );
    }
    if (error.code === "23503" && error.constraint === "schedule_assignments_room_id_fkey") {
      throw createHttpError(404, "ROOM_NOT_FOUND", "Room not found.");
    }
    if (error.code === "23514") {
      throw createHttpError(
        409,
        "SCHEDULE_NOT_EDITABLE",
        "Only draft schedule assignments can be edited."
      );
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
};

module.exports = {
  SCHEDULE_COLUMNS,
  createHttpError,
  discardDraftSchedule,
  getLatestDraftForEvent,
  getScheduleByIdForCoordinator,
  listAvailableRoomsForAssignment,
  listSchedulesForEvent,
  mapScheduleMetadata,
  persistDraftSchedule,
  updateDraftAssignmentRoom,
};
