const pool = require("../config/db");
const { isValidPositiveBigInt, isValidPositiveInt } = require("../utils/validators");

const mapNotification = (row) => ({
  id: String(row.id),
  type: row.type,
  title: row.title,
  message: row.message,
  eventId: row.event_id !== undefined && row.event_id !== null ? String(row.event_id) : null,
  isRead: Boolean(row.is_read),
  createdAt: row.created_at,
});

const listMyNotifications = async (req, res) => {
  const userId = req.user && req.user.userId;
  if (!isValidPositiveInt(userId)) {
    return res.status(401).json({ message: "The authenticated user is invalid." });
  }

  try {
    const result = await pool.query(
      `SELECT id, type, title, message, event_id, is_read, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 50`,
      [Number(userId)]
    );
    const notifications = result.rows.map(mapNotification);
    const unreadCount = notifications.filter((n) => !n.isRead).length;
    return res.status(200).json({ unreadCount, notifications });
  } catch (error) {
    console.error("Notification lookup error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not retrieve notifications due to a server error.",
    });
  }
};

const markNotificationRead = async (req, res) => {
  const userId = req.user && req.user.userId;
  if (!isValidPositiveInt(userId)) {
    return res.status(401).json({ message: "The authenticated user is invalid." });
  }
  if (!isValidPositiveBigInt(req.params.id)) {
    return res.status(400).json({ message: "Notification id must be a positive integer." });
  }

  try {
    const result = await pool.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [req.params.id, Number(userId)]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: "Notification not found." });
    }
    return res.status(200).json({ message: "Notification marked as read." });
  } catch (error) {
    console.error("Notification update error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not update notification due to a server error.",
    });
  }
};

const markAllNotificationsRead = async (req, res) => {
  const userId = req.user && req.user.userId;
  if (!isValidPositiveInt(userId)) {
    return res.status(401).json({ message: "The authenticated user is invalid." });
  }

  try {
    await pool.query(
      `UPDATE notifications
       SET is_read = TRUE
       WHERE user_id = $1 AND is_read = FALSE`,
      [Number(userId)]
    );
    return res.status(200).json({ message: "All notifications marked as read." });
  } catch (error) {
    console.error("Notification read-all error:", error.code || "database error");
    return res.status(500).json({
      message: "Could not update notifications due to a server error.",
    });
  }
};

module.exports = {
  listMyNotifications,
  markNotificationRead,
  markAllNotificationsRead,
};
