const express = require("express");
const authenticateToken = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
  createHold,
  confirmBooking,
  releaseHold,
  cancelBooking,
  listMyBookings,
  listInterviewerBookings,
} = require("../controllers/bookingController");

const router = express.Router();

router.use(authenticateToken);
router.get("/me", authorizeRoles("candidate"), listMyBookings);
router.get("/interviewer", authorizeRoles("interviewer"), listInterviewerBookings);
router.post("/holds", authorizeRoles("candidate"), createHold);
router.delete("/holds/:holdId", authorizeRoles("candidate"), releaseHold);
router.post("/confirm", authorizeRoles("candidate"), confirmBooking);
router.delete(
  "/:bookingId",
  authorizeRoles("candidate", "interviewer", "coordinator"),
  cancelBooking
);

module.exports = router;
