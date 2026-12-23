const express = require("express");
const authenticateToken = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const { searchCandidates } = require("../controllers/candidateController");

const router = express.Router();

router.use(authenticateToken, authorizeRoles("coordinator"));
router.get("/", searchCandidates);

module.exports = router;
