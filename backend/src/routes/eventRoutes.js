const express = require("express");
const authenticateToken = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
  createEvent,
  getEvents,
  getEventById,
  updateEvent,
} = require("../controllers/eventController");
const {
  getWorkingHours,
  createWorkingHour,
  deleteWorkingHour,
  getRounds,
  createRound,
  updateRound,
  deleteRound,
} = require("../controllers/eventConfigurationController");
const {
  getEventCandidates,
  enrollCandidate,
  removeCandidate,
} = require("../controllers/eventEnrollmentController");
const {
  listOwnEventAvailability,
  createOwnEventAvailability,
  deleteOwnFutureEventAvailability,
  getEventSlots,
} = require("../controllers/candidateAvailabilityController");
const { listEventBookings } = require("../controllers/bookingController");
const {
  getLatestDraftSchedule,
  listEventSchedules,
} = require("../controllers/scheduleController");

const router = express.Router();

router.use(authenticateToken);
router.get("/", getEvents);
router.get("/:id/working-hours", authorizeRoles("coordinator"), getWorkingHours);
router.post("/:id/working-hours", authorizeRoles("coordinator"), createWorkingHour);
router.delete(
  "/:id/working-hours/:workingHourId",
  authorizeRoles("coordinator"),
  deleteWorkingHour
);
router.get(
  "/:id/rounds",
  authorizeRoles("coordinator", "candidate"),
  getRounds
);
router.post("/:id/rounds", authorizeRoles("coordinator"), createRound);
router.patch("/:id/rounds/:roundId", authorizeRoles("coordinator"), updateRound);
router.delete("/:id/rounds/:roundId", authorizeRoles("coordinator"), deleteRound);
router.get("/:id/candidates", authorizeRoles("coordinator"), getEventCandidates);
router.post("/:id/candidates", authorizeRoles("coordinator"), enrollCandidate);
router.delete(
  "/:id/candidates/:candidateId",
  authorizeRoles("coordinator"),
  removeCandidate
);
router.get(
  "/:id/my-availability",
  authorizeRoles("candidate"),
  listOwnEventAvailability
);
router.post(
  "/:id/my-availability",
  authorizeRoles("candidate"),
  createOwnEventAvailability
);
router.delete(
  "/:id/my-availability/:slotId",
  authorizeRoles("candidate"),
  deleteOwnFutureEventAvailability
);
router.get(
  "/:id/slots",
  authorizeRoles("candidate"),
  getEventSlots
);
router.get(
  "/:id/bookings",
  authorizeRoles("coordinator"),
  listEventBookings
);
router.get(
  "/:id/schedules/latest",
  authorizeRoles("coordinator"),
  getLatestDraftSchedule
);
router.get(
  "/:id/schedules",
  authorizeRoles("coordinator"),
  listEventSchedules
);
router.get("/:id", getEventById);
router.post("/", authorizeRoles("coordinator"), createEvent);
router.patch("/:id", authorizeRoles("coordinator"), updateEvent);

module.exports = router;
