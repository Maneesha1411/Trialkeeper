const express = require("express");
const authenticateToken = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const {
  createHold,
  confirmBooking,
  listMyBookings,
} = require("../controllers/bookingController");

const router = express.Router();

router.use(authenticateToken, authorizeRoles("candidate"));
router.get("/me", listMyBookings);
router.post("/holds", createHold);
router.post("/confirm", confirmBooking);

module.exports = router;
