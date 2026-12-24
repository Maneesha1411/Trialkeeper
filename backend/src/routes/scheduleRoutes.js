
const express = require("express");
const authenticateToken = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
  discardSchedule,
  generateSchedule,
  getAssignmentAvailableRooms,
  getScheduleById,
  publishSchedule,
  updateAssignmentRoom,
} = require("../controllers/scheduleController");

const router = express.Router();

router.use(authenticateToken, authorizeRoles("coordinator"));

router.post("/generate", generateSchedule);
router.post("/:scheduleId/publish", publishSchedule);
router.get(
  "/:scheduleId/assignments/:assignmentId/available-rooms",
  getAssignmentAvailableRooms
);
router.patch(
  "/:scheduleId/assignments/:assignmentId/room",
  updateAssignmentRoom
);
router.get("/:scheduleId", getScheduleById);
router.delete("/:scheduleId", discardSchedule);

module.exports = router;
