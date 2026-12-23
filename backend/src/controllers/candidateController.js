const pool = require("../config/db");

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MIN_SEARCH_LENGTH = 2;
const MAX_SEARCH_LENGTH = 100;

const escapeLikePattern = (value) =>
  value.replace(/[\\%_]/g, "\\$&");

const searchCandidates = async (req, res) => {
  const rawSearch = req.query.search !== undefined ? req.query.search : req.query.q;
  if (typeof rawSearch !== "string") {
    return res.status(400).json({
      error: {
        code: "INVALID_SEARCH",
        message: "Provide a search query string of at least 2 characters.",
      },
    });
  }

  const trimmed = rawSearch.trim();
  if (trimmed.length < MIN_SEARCH_LENGTH || trimmed.length > MAX_SEARCH_LENGTH) {
    return res.status(400).json({
      error: {
        code: "INVALID_SEARCH",
        message: `search must be between ${MIN_SEARCH_LENGTH} and ${MAX_SEARCH_LENGTH} characters.`,
      },
    });
  }

  let limit = DEFAULT_LIMIT;
  if (req.query.limit !== undefined) {
    if (
      typeof req.query.limit !== "string" ||
      !/^[1-9]\d*$/.test(req.query.limit) ||
      Number(req.query.limit) > MAX_LIMIT
    ) {
      return res.status(400).json({
        error: {
          code: "INVALID_LIMIT",
          message: `limit must be an integer between 1 and ${MAX_LIMIT}.`,
        },
      });
    }
    limit = Number(req.query.limit);
  }

  const pattern = `%${escapeLikePattern(trimmed)}%`;

  try {
    const result = await pool.query(
      `SELECT id, name, email
       FROM users
       WHERE role = 'candidate'
         AND (name ILIKE $1 ESCAPE '\\' OR email ILIKE $1 ESCAPE '\\')
       ORDER BY name ASC, id ASC
       LIMIT $2`,
      [pattern, limit]
    );

    return res.status(200).json({
      candidates: result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        email: row.email,
      })),
    });
  } catch (error) {
    console.error("Candidate search error:", error.code || "database error");
    return res.status(500).json({
      error: {
        code: "CANDIDATE_SEARCH_FAILED",
        message: "Candidates could not be searched due to a server error.",
      },
    });
  }
};

module.exports = { searchCandidates };
