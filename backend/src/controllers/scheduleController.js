const pool = require("../config/db");
const { loadSchedulingContext } = require("../services/schedulingDataService");
const { mergeScheduleDiagnostics } = require("../services/schedulingDiagnosticsService");
const { requestSchedule } = require("../services/schedulingSolverClient");
const { validateSolverResponse } = require("../services/schedulingValidation");
const {
  discardDraftSchedule,
  getLatestDraftForEvent,
  getScheduleByIdForCoordinator,
  listAvailableRoomsForAssignment,
  listSchedulesForEvent,
  persistDraftSchedule,
  updateDraftAssignmentRoom,
} = require("../services/schedulePersistenceService");
const { publishDraftSchedule } = require("../services/schedulePublishingService");

const NO_AVAILABILITY_MESSAGE =
  "Candidate has no usable future availability for this event.";
const NO_COMPATIBLE_ASSIGNMENT_MESSAGE =
  "No qualified interviewer and valid time satisfy availability, working hours, and breaks.";
const MAX_BIGINT = 9223372036854775807n;
const MAX_INTEGER = 2147483647n;

const apiErrorResponse = (res, status, code, message) =>
  res.status(status).json({ error: { code, message } });

const requestCoordinatorId = (req) => {
  const value = req.user && req.user.userId;
  if (
    typeof value !== "string" &&
    !(typeof value === "number" && Number.isSafeInteger(value))
  ) {
    return null;
  }
  const text = String(value);
  return /^[1-9]\d{0,9}$/.test(text) && BigInt(text) <= MAX_INTEGER
    ? Number(text)
    : null;
};

const buildUnscheduledEntries = (candidates, rounds, reasonCode, message) => {
  const entries = [];
  for (const candidate of candidates) {
    for (const round of rounds) {
      entries.push({
        candidateId: String(candidate.candidateId),
        roundId: round.roundId,
        reasonCode,
        message,
      });
    }
  }
  return entries;
};

const summarizeScheduleStatus = (schedule, unscheduled) => {
  if (schedule.length === 0) {
    return {
      status: "unschedulable",
      message: "No required interviews could be scheduled.",
    };
  }
  if (unscheduled.length > 0) {
    return {
      status: "partial",
      message: "A partial schedule was generated.",
    };
  }
  return {
    status: "success",
    message: "All required interviews were scheduled.",
  };
};

const errorResponse = (code, message, path) => ({
  status: "error",
  message,
  schedule: [],
  unscheduled: [],
  errors: [{ code, message, ...(path ? { path } : {}) }],
});

const isValidBigIntId = (value) => {
  if (
    typeof value !== "string" &&
    !(typeof value === "number" && Number.isSafeInteger(value))
  ) {
    return false;
  }
  const stringValue = String(value);
  return (
    /^[1-9]\d{0,18}$/.test(stringValue) &&
    BigInt(stringValue) <= MAX_BIGINT
  );
};

const isValidEventId = isValidBigIntId;

const withPersistedDraft = (response, savedSchedule) => ({
  ...response,
  scheduleId: savedSchedule.id,
  eventId: savedSchedule.eventId,
  version: savedSchedule.version,
  draftStatus: savedSchedule.status,
  createdAt: savedSchedule.createdAt,
  updatedAt: savedSchedule.updatedAt,
});

const respondToScheduleError = (res, error, operation) => {
  if (error.statusCode) {
    const body = { error: { code: error.code, message: error.message } };
    if (Array.isArray(error.conflicts) && error.conflicts.length > 0) {
      body.error.conflicts = error.conflicts;
    }
    return res.status(error.statusCode).json(body);
  }
  console.error(`${operation} error:`, error.code || "database error");
  return apiErrorResponse(
    res,
    500,
    "SCHEDULE_REQUEST_FAILED",
    "Schedule request could not be completed due to a server error."
  );
};

const generateSchedule = async (req, res) => {
  if (
    !req.body ||
    typeof req.body !== "object" ||
    Array.isArray(req.body) ||
    Object.keys(req.body).length !== 1 ||
    !Object.hasOwn(req.body, "eventId") ||
    !isValidEventId(req.body.eventId)
  ) {
    return res.status(400).json(
      errorResponse(
        "INVALID_REQUEST",
        "Request body must contain only a valid eventId.",
        "eventId"
      )
    );
  }

  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return res.status(401).json(
      errorResponse(
        "INVALID_TOKEN",
        "The authenticated coordinator is invalid."
      )
    );
  }

  try {
    const context = await loadSchedulingContext(
      pool,
      String(req.body.eventId),
      coordinatorId
    );
    const {
      solverRequest,
      fullRequest,
      eligibleCandidates,
      excludedCandidates,
      eligibleInterviewers,
      interviewerNamesById = {},
      candidateDiagnosticsById = new Map(),
      interviewerDiagnosticsPool = [],
    } = context;

    const excludedEntries = buildUnscheduledEntries(
      excludedCandidates,
      fullRequest.rounds,
      "NO_AVAILABILITY",
      NO_AVAILABILITY_MESSAGE
    );

    if (eligibleCandidates.length === 0 || eligibleInterviewers.length === 0) {
      const noInterviewerEntries =
        eligibleCandidates.length === 0
          ? []
          : buildUnscheduledEntries(
              eligibleCandidates,
              fullRequest.rounds,
              "NO_COMPATIBLE_ASSIGNMENT",
              NO_COMPATIBLE_ASSIGNMENT_MESSAGE
            );
      const unscheduled = [...noInterviewerEntries, ...excludedEntries];
      const finalResponse = {
        ...summarizeScheduleStatus([], unscheduled),
        schedule: [],
        unscheduled,
        errors: [],
      };

      try {
        validateSolverResponse(finalResponse, fullRequest);
      } catch (error) {
        console.error("Scheduling response validation failed:", error.code);
        return res.status(502).json(
          errorResponse(
            error.code || "INVALID_SOLVER_RESPONSE",
            "The scheduling solver returned an invalid schedule.",
            error.path
          )
        );
      }

      finalResponse.diagnostics = mergeScheduleDiagnostics({
        finalResponse,
        pythonDiagnostics: null,
        excludedCandidates,
        candidateDiagnosticsById,
        interviewerDiagnosticsPool,
        fullRequest,
      });

      const savedSchedule = await persistDraftSchedule(pool, {
        eventId: String(req.body.eventId),
        coordinatorId,
        response: finalResponse,
      });

      return res.status(200).json(withPersistedDraft(finalResponse, savedSchedule));
    }

    const solverResult = await requestSchedule(solverRequest);

    try {
      validateSolverResponse(solverResult.body, solverRequest);
    } catch (error) {
      console.error("Scheduling solver response validation failed:", error.code);
      return res.status(502).json(
        errorResponse(
          error.code || "INVALID_SOLVER_RESPONSE",
          "The scheduling solver returned an invalid schedule.",
          error.path
        )
      );
    }

    if (solverResult.body.status === "error") {
      return res.status(solverResult.httpStatus).json(solverResult.body);
    }

    const mergedSchedule = solverResult.body.schedule;
    const mergedUnscheduled = [
      ...solverResult.body.unscheduled,
      ...excludedEntries,
    ];
    const finalResponse = {
      ...summarizeScheduleStatus(mergedSchedule, mergedUnscheduled),
      schedule: mergedSchedule,
      unscheduled: mergedUnscheduled,
      errors: [],
    };

    try {
      validateSolverResponse(finalResponse, fullRequest);
    } catch (error) {
      console.error("Merged schedule validation failed:", error.code);
      return res.status(502).json(
        errorResponse(
          error.code || "INVALID_SOLVER_RESPONSE",
          "The scheduling solver returned an invalid schedule.",
          error.path
        )
      );
    }

    let roomNamesById = null;
    if (
      Array.isArray(finalResponse.schedule) &&
      finalResponse.schedule.some(
        (item) => item.roomId !== undefined && item.roomId !== null
      )
    ) {
      const roomsResult = await pool.query(`SELECT id, name FROM rooms`);
      roomNamesById = new Map(
        roomsResult.rows.map((r) => [String(r.id), r.name])
      );
    }

    if (Array.isArray(finalResponse.schedule) && finalResponse.schedule.length > 0) {
      finalResponse.schedule = finalResponse.schedule.map((item) => ({
        ...item,
        interviewerName:
          item.interviewerId !== undefined && item.interviewerId !== null
            ? (interviewerNamesById[String(item.interviewerId)] ?? null)
            : null,
        ...(roomNamesById
          ? {
              roomName:
                item.roomId !== undefined && item.roomId !== null
                  ? (roomNamesById.get(String(item.roomId)) ?? null)
                  : null,
            }
          : {}),
      }));
    }

    finalResponse.diagnostics = mergeScheduleDiagnostics({
      finalResponse,
      pythonDiagnostics: solverResult.body.diagnostics || null,
      excludedCandidates,
      candidateDiagnosticsById,
      interviewerDiagnosticsPool,
      fullRequest,
    });

    const savedSchedule = await persistDraftSchedule(pool, {
      eventId: String(req.body.eventId),
      coordinatorId,
      response: finalResponse,
      allowedRoomIds: (fullRequest.rooms || []).map((room) => room.roomId),
    });

    return res.status(200).json(withPersistedDraft(finalResponse, savedSchedule));
  } catch (error) {
    if (error.statusCode) {
      return res.status(error.statusCode).json(
        errorResponse(error.code, error.message, error.path)
      );
    }

    console.error("Schedule generation database error:", error.code || "database error");
    return res.status(500).json(
      errorResponse(
        "DATABASE_ERROR",
        "Scheduling data could not be loaded due to a server error."
      )
    );
  }
};

const getLatestDraftSchedule = async (req, res) => {
  if (!isValidEventId(req.params.id)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_EVENT_ID",
      "Event id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  try {
    const schedule = await getLatestDraftForEvent(pool, {
      eventId: String(req.params.id),
      coordinatorId,
    });
    return res.status(200).json({ schedule });
  } catch (error) {
    return respondToScheduleError(res, error, "Latest draft schedule lookup");
  }
};

const getScheduleById = async (req, res) => {
  if (!isValidBigIntId(req.params.scheduleId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_SCHEDULE_ID",
      "Schedule id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  try {
    const schedule = await getScheduleByIdForCoordinator(pool, {
      scheduleId: String(req.params.scheduleId),
      coordinatorId,
    });
    return res.status(200).json({ schedule });
  } catch (error) {
    return respondToScheduleError(res, error, "Schedule lookup");
  }
};

const listEventSchedules = async (req, res) => {
  if (!isValidEventId(req.params.id)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_EVENT_ID",
      "Event id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  try {
    const schedules = await listSchedulesForEvent(pool, {
      eventId: String(req.params.id),
      coordinatorId,
    });
    return res.status(200).json({ schedules });
  } catch (error) {
    return respondToScheduleError(res, error, "Schedule history lookup");
  }
};

const discardSchedule = async (req, res) => {
  if (!isValidBigIntId(req.params.scheduleId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_SCHEDULE_ID",
      "Schedule id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  try {
    const schedule = await discardDraftSchedule(pool, {
      scheduleId: String(req.params.scheduleId),
      coordinatorId,
    });
    return res.status(200).json({
      message: "Schedule draft discarded successfully.",
      schedule,
    });
  } catch (error) {
    return respondToScheduleError(res, error, "Schedule discard");
  }
};

const publishSchedule = async (req, res) => {
  if (!isValidBigIntId(req.params.scheduleId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_SCHEDULE_ID",
      "Schedule id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  if (
    req.body !== undefined &&
    (req.body === null || typeof req.body !== "object" || Array.isArray(req.body) || Object.keys(req.body).length > 0)
  ) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_REQUEST",
      "Publish request body must be empty."
    );
  }
  try {
    const result = await publishDraftSchedule(pool, {
      scheduleId: String(req.params.scheduleId),
      coordinatorId,
    });
    return res.status(200).json({
      message: "Schedule published successfully.",
      schedule: result.schedule,
      bookings: result.bookings,
    });
  } catch (error) {
    return respondToScheduleError(res, error, "Schedule publish");
  }
};

const getAssignmentAvailableRooms = async (req, res) => {
  if (!isValidBigIntId(req.params.scheduleId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_SCHEDULE_ID",
      "Schedule id must be a positive integer."
    );
  }
  if (!isValidBigIntId(req.params.assignmentId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_ASSIGNMENT_ID",
      "Assignment id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }
  try {
    const result = await listAvailableRoomsForAssignment(pool, {
      scheduleId: String(req.params.scheduleId),
      assignmentId: String(req.params.assignmentId),
      coordinatorId,
    });
    return res.status(200).json(result);
  } catch (error) {
    return respondToScheduleError(res, error, "Available rooms lookup");
  }
};

const updateAssignmentRoom = async (req, res) => {
  if (!isValidBigIntId(req.params.scheduleId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_SCHEDULE_ID",
      "Schedule id must be a positive integer."
    );
  }
  if (!isValidBigIntId(req.params.assignmentId)) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_ASSIGNMENT_ID",
      "Assignment id must be a positive integer."
    );
  }
  const coordinatorId = requestCoordinatorId(req);
  if (coordinatorId === null) {
    return apiErrorResponse(
      res,
      401,
      "INVALID_TOKEN",
      "The authenticated coordinator is invalid."
    );
  }

  const body = req.body;
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !Object.hasOwn(body, "roomId")
  ) {
    return apiErrorResponse(
      res,
      400,
      "INVALID_REQUEST",
      "Request body must contain only roomId."
    );
  }

  let roomId = null;
  if (body.roomId !== null) {
    if (!isValidBigIntId(body.roomId)) {
      return apiErrorResponse(
        res,
        400,
        "INVALID_ROOM_ID",
        "roomId must be null or a positive integer."
      );
    }
    roomId = String(body.roomId);
  }

  try {
    const assignment = await updateDraftAssignmentRoom(pool, {
      scheduleId: String(req.params.scheduleId),
      assignmentId: String(req.params.assignmentId),
      coordinatorId,
      roomId,
    });
    return res.status(200).json({
      message: "Assignment room updated successfully.",
      assignment,
    });
  } catch (error) {
    return respondToScheduleError(res, error, "Assignment room update");
  }
};

module.exports = {
  discardSchedule,
  generateSchedule,
  getAssignmentAvailableRooms,
  getLatestDraftSchedule,
  getScheduleById,
  listEventSchedules,
  publishSchedule,
  updateAssignmentRoom,
};
