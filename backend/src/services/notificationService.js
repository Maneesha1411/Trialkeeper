const createNotification = async (
  db,
  { userId, type, title, message, eventId = null }
) => {
  await db.query(
    `INSERT INTO notifications (user_id, type, title, message, event_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, type, title, message, eventId]
  );
};

module.exports = { createNotification };
