export function getBrowserTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!tz) return "Local timezone";
    return tz === "Asia/Calcutta" ? "Asia/Kolkata" : tz;
  } catch {
    return "Local timezone";
  }
}

export function getUtcOffsetMinutes(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);

  const values = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  }

  const zonedAsUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second
  );
  const utcSeconds = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((zonedAsUtc - utcSeconds) / 60000);
}

export function doTimeZonesDifferForEvent(
  userTimeZone,
  eventTimeZone,
  startDate,
  endDate
) {
  if (!userTimeZone || !eventTimeZone || userTimeZone === "Local timezone") {
    return false;
  }
  try {
    const checkDates = [
      new Date(`${startDate}T00:00:00.000Z`),
      new Date(`${endDate}T23:59:00.000Z`),
    ];
    return checkDates.some(
      (date) =>
        getUtcOffsetMinutes(date, userTimeZone) !==
        getUtcOffsetMinutes(date, eventTimeZone)
    );
  } catch {
    return false;
  }
}
