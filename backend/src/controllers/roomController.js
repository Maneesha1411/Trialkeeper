const pool = require("../config/db");
const { isValidPositiveBigInt } = require("../utils/validators");

const errorResponse = (res, status, code, message) =>
  res.status(status).json({ error: { code, message } });

const mapRoom = (row) => ({
  id: String(row.id),
  name: row.name,
  location: row.location ?? "",
  capacity: Number(row.capacity),
});

const listRooms = async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, name, location, capacity
       FROM rooms
       ORDER BY LOWER(name) ASC, id ASC`
    );
    return res.status(200).json({
      rooms: result.rows.map(mapRoom),
    });
  } catch (error) {
    console.error("Room list error:", error.code || "database error");
    return errorResponse(
      res,
      500,
      "ROOM_QUERY_FAILED",
      "Rooms could not be retrieved due to a server error."
    );
  }
};

const createRoom = async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(res, 400, "INVALID_ROOM", "Request body must be a JSON object.");
  }

  const allowed = new Set(["name", "location", "capacity"]);
  if (Object.keys(body).some((field) => !allowed.has(field))) {
    return errorResponse(
      res,
      400,
      "INVALID_ROOM",
      "Only name, location, and capacity may be provided."
    );
  }

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) {
    return errorResponse(
      res,
      400,
      "INVALID_ROOM",
      "name must be a non-empty string of at most 100 characters."
    );
  }

  const location = body.location === undefined ? "" : body.location;
  if (typeof location !== "string" || location.trim().length > 255) {
    return errorResponse(
      res,
      400,
      "INVALID_ROOM",
      "location must be a string of at most 255 characters."
    );
  }

  const capacity = body.capacity === undefined ? 1 : body.capacity;
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 2147483647) {
    return errorResponse(
      res,
      400,
      "INVALID_ROOM",
      "capacity must be a positive integer."
    );
  }

  try {
    const result = await pool.query(
      `INSERT INTO rooms (name, location, capacity)
       VALUES ($1, $2, $3)
       RETURNING id, name, location, capacity`,
      [name, location.trim(), capacity]
    );
    return res.status(201).json({ room: mapRoom(result.rows[0]) });
  } catch (error) {
    if (error.code === "23505") {
      return errorResponse(
        res,
        409,
        "ROOM_NAME_EXISTS",
        "A room with this name already exists."
      );
    }
    console.error("Room creation error:", error.code || "database error");
    return errorResponse(
      res,
      500,
      "ROOM_CREATE_FAILED",
      "Room could not be created due to a server error."
    );
  }
};

const updateRoom = async (req, res) => {
  if (!isValidPositiveBigInt(req.params.id)) {
    return errorResponse(res, 400, "INVALID_ROOM_ID", "Room id must be a positive integer.");
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return errorResponse(res, 400, "INVALID_ROOM", "Request body must be a JSON object.");
  }

  const fields = Object.keys(body);
  const allowed = new Set(["name", "location", "capacity"]);
  if (fields.length === 0 || fields.some((field) => !allowed.has(field))) {
    return errorResponse(
      res,
      400,
      "INVALID_ROOM",
      "Provide name, location, or capacity to update."
    );
  }

  const assignments = [];
  const values = [];

  if (Object.hasOwn(body, "name")) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name || name.length > 100) {
      return errorResponse(
        res,
        400,
        "INVALID_ROOM",
        "name must be a non-empty string of at most 100 characters."
      );
    }
    values.push(name);
    assignments.push(`name = $${values.length}`);
  }

  if (Object.hasOwn(body, "location")) {
    if (typeof body.location !== "string" || body.location.trim().length > 255) {
      return errorResponse(
        res,
        400,
        "INVALID_ROOM",
        "location must be a string of at most 255 characters."
      );
    }
    values.push(body.location.trim());
    assignments.push(`location = $${values.length}`);
  }

  if (Object.hasOwn(body, "capacity")) {
    if (
      !Number.isInteger(body.capacity) ||
      body.capacity < 1 ||
      body.capacity > 2147483647
    ) {
      return errorResponse(
        res,
        400,
        "INVALID_ROOM",
        "capacity must be a positive integer."
      );
    }
    values.push(body.capacity);
    assignments.push(`capacity = $${values.length}`);
  }

  values.push(req.params.id);

  try {
    const result = await pool.query(
      `UPDATE rooms
       SET ${assignments.join(", ")}
       WHERE id = $${values.length}
       RETURNING id, name, location, capacity`,
      values
    );
    if (result.rows.length === 0) {
      return errorResponse(res, 404, "ROOM_NOT_FOUND", "Room not found.");
    }
    return res.status(200).json({ room: mapRoom(result.rows[0]) });
  } catch (error) {
    if (error.code === "23505") {
      return errorResponse(
        res,
        409,
        "ROOM_NAME_EXISTS",
        "A room with this name already exists."
      );
    }
    console.error("Room update error:", error.code || "database error");
    return errorResponse(
      res,
      500,
      "ROOM_UPDATE_FAILED",
      "Room could not be updated due to a server error."
    );
  }
};

const deleteRoom = async (req, res) => {
  if (!isValidPositiveBigInt(req.params.id)) {
    return errorResponse(res, 400, "INVALID_ROOM_ID", "Room id must be a positive integer.");
  }

  try {
    const bookingCheck = await pool.query(
      `SELECT id
       FROM interview_bookings
       WHERE room_id = $1
       LIMIT 1`,
      [req.params.id]
    );
    if (bookingCheck.rows.length > 0) {
      return errorResponse(
        res,
        409,
        "ROOM_IN_USE",
        "Room cannot be deleted because it has bookings."
      );
    }

    const result = await pool.query(
      `DELETE FROM rooms
       WHERE id = $1
       RETURNING id`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return errorResponse(res, 404, "ROOM_NOT_FOUND", "Room not found.");
    }
    return res.status(200).json({ message: "Room deleted successfully." });
  } catch (error) {
    if (error.code === "23503") {
      return errorResponse(
        res,
        409,
        "ROOM_IN_USE",
        "Room cannot be deleted because it has bookings."
      );
    }
    console.error("Room deletion error:", error.code || "database error");
    return errorResponse(
      res,
      500,
      "ROOM_DELETE_FAILED",
      "Room could not be deleted due to a server error."
    );
  }
};

module.exports = { listRooms, createRoom, updateRoom, deleteRoom };
