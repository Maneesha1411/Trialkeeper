const toMillis = (value) => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : NaN;
  }
  if (value instanceof Date) {
    return value.getTime();
  }
  return Date.parse(value);
};

const intervalsOverlap = (left, right) => {
  const leftStart = toMillis(left.startTime ?? left.start);
  const leftEnd = toMillis(left.endTime ?? left.end);
  const rightStart = toMillis(right.startTime ?? right.start);
  const rightEnd = toMillis(right.endTime ?? right.end);
  if (
    !Number.isFinite(leftStart) ||
    !Number.isFinite(leftEnd) ||
    !Number.isFinite(rightStart) ||
    !Number.isFinite(rightEnd)
  ) {
    return false;
  }
  return leftStart < rightEnd && leftEnd > rightStart;
};

const mergeIntervals = (intervals) => {
  const parsed = intervals
    .map((interval) => ({
      start: toMillis(interval.startTime ?? interval.start),
      end: toMillis(interval.endTime ?? interval.end),
    }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged = [];
  for (const item of parsed) {
    if (merged.length === 0 || item.start > merged[merged.length - 1].end) {
      merged.push({ ...item });
    } else if (item.end > merged[merged.length - 1].end) {
      merged[merged.length - 1].end = item.end;
    }
  }

  return merged.map((item) => ({
    startTime: new Date(item.start).toISOString(),
    endTime: new Date(item.end).toISOString(),
  }));
};

const clipIntervals = (intervals, rangeStart, rangeEnd) => {
  const minStart = toMillis(rangeStart);
  const maxEnd = toMillis(rangeEnd);
  if (!Number.isFinite(minStart) || !Number.isFinite(maxEnd) || maxEnd <= minStart) {
    return [];
  }

  const clipped = [];
  for (const interval of intervals) {
    const start = Math.max(toMillis(interval.startTime ?? interval.start), minStart);
    const end = Math.min(toMillis(interval.endTime ?? interval.end), maxEnd);
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      clipped.push({
        startTime: new Date(start).toISOString(),
        endTime: new Date(end).toISOString(),
      });
    }
  }
  return clipped;
};

const subtractIntervals = (intervals, blockedIntervals, bufferMinutes = 0) => {
  const bufferMs = bufferMinutes * 60 * 1000;
  let available = intervals
    .map((interval) => ({
      start: toMillis(interval.startTime ?? interval.start),
      end: toMillis(interval.endTime ?? interval.end),
    }))
    .filter((item) => Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start);

  for (const blocked of blockedIntervals) {
    const rawStart = toMillis(blocked.startTime ?? blocked.start);
    const rawEnd = toMillis(blocked.endTime ?? blocked.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) {
      continue;
    }
    const blockedStart = rawStart - bufferMs;
    const blockedEnd = rawEnd + bufferMs;
    available = available.flatMap((interval) => {
      if (blockedEnd <= interval.start || blockedStart >= interval.end) {
        return [interval];
      }

      const remaining = [];
      if (blockedStart > interval.start) {
        remaining.push({ start: interval.start, end: blockedStart });
      }
      if (blockedEnd < interval.end) {
        remaining.push({ start: blockedEnd, end: interval.end });
      }
      return remaining;
    });
  }

  return available
    .filter((interval) => interval.end > interval.start)
    .map((interval) => ({
      startTime: new Date(interval.start).toISOString(),
      endTime: new Date(interval.end).toISOString(),
    }));
};

const subtractAvailabilityWindows = (
  windows,
  blockedByInterviewer,
  { minDurationMinutes = 0, rangeStart = null, rangeEnd = null } = {}
) => {
  const minDurationMs = Math.max(0, minDurationMinutes) * 60 * 1000;
  const result = [];

  for (const window of windows) {
    let base = [{ startTime: window.startTime, endTime: window.endTime }];
    if (rangeStart !== null && rangeEnd !== null) {
      base = clipIntervals(base, rangeStart, rangeEnd);
    }
    if (base.length === 0) {
      continue;
    }

    const blocked = blockedByInterviewer.get(String(window.interviewerId)) || [];
    const freeParts = subtractIntervals(base, blocked, 0);

    for (const part of freeParts) {
      if (toMillis(part.endTime) - toMillis(part.startTime) >= minDurationMs) {
        result.push({
          availabilityId: String(window.availabilityId),
          startTime: part.startTime,
          endTime: part.endTime,
        });
      }
    }
  }

  result.sort((a, b) => {
    const startDiff = toMillis(a.startTime) - toMillis(b.startTime);
    if (startDiff !== 0) {
      return startDiff;
    }
    const endDiff = toMillis(a.endTime) - toMillis(b.endTime);
    if (endDiff !== 0) {
      return endDiff;
    }
    return a.availabilityId.localeCompare(b.availabilityId);
  });

  return result;
};

const WEEKDAY_NAMES = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

const normalizeSkill = (value) =>
  String(value).trim().toLowerCase().replace(/ß/g, "ss").replace(/ς/g, "σ");

const hasAllRequiredSkills = (interviewerSkills = [], requiredSkills = []) => {
  if (!Array.isArray(requiredSkills) || requiredSkills.length === 0) {
    return true;
  }
  const available = new Set(
    (Array.isArray(interviewerSkills) ? interviewerSkills : []).map(normalizeSkill)
  );
  return requiredSkills.every((skill) => available.has(normalizeSkill(skill)));
};

const getTimeZoneOffsetMs = (utcMs, timeZone) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));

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
  const roundedUtc = Math.floor(utcMs / 1000) * 1000;
  return zonedAsUtc - roundedUtc;
};

const zonedDateTimeToMs = (ymd, hms, timeZone) => {
  const [year, month, day] = ymd.split("-").map(Number);
  const [hour, minute, secondPart = "0"] = hms.split(":");
  const second = Math.floor(Number(secondPart));
  const approxUtc = Date.UTC(year, month - 1, day, Number(hour), Number(minute), second);
  const offset1 = getTimeZoneOffsetMs(approxUtc, timeZone);
  const firstGuess = approxUtc - offset1;
  const offset2 = getTimeZoneOffsetMs(firstGuess, timeZone);
  return approxUtc - offset2;
};

const getWorkingHourIntervals = (startDate, endDate, timeZone, workingHours = []) => {
  if (!startDate || !endDate || !timeZone || !Array.isArray(workingHours) || workingHours.length === 0) {
    return [];
  }

  const raw = [];
  const cursor = new Date(`${startDate}T12:00:00.000Z`);
  const endCursor = new Date(`${endDate}T12:00:00.000Z`);

  while (cursor.getTime() <= endCursor.getTime()) {
    const ymd = cursor.toISOString().slice(0, 10);
    const weekday = WEEKDAY_NAMES[cursor.getUTCDay()];

    for (const wh of workingHours) {
      const day = String(wh.day_of_week ?? wh.dayOfWeek ?? "").toUpperCase();
      if (day !== weekday) {
        continue;
      }
      const startTime = wh.start_time ?? wh.startTime;
      const endTime = wh.end_time ?? wh.endTime;
      if (!startTime || !endTime) {
        continue;
      }
      const startMs = zonedDateTimeToMs(ymd, startTime, timeZone);
      const endMs = zonedDateTimeToMs(ymd, endTime, timeZone);
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
        raw.push({
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(endMs).toISOString(),
        });
      }
    }

    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return mergeIntervals(raw);
};

const intersectIntervals = (intervals, allowedIntervals) => {
  if (!Array.isArray(intervals) || !Array.isArray(allowedIntervals)) {
    return [];
  }
  const result = [];
  for (const iv of intervals) {
    const aStart = toMillis(iv.startTime ?? iv.start);
    const aEnd = toMillis(iv.endTime ?? iv.end);
    if (!Number.isFinite(aStart) || !Number.isFinite(aEnd) || aEnd <= aStart) {
      continue;
    }
    for (const allowed of allowedIntervals) {
      const bStart = toMillis(allowed.startTime ?? allowed.start);
      const bEnd = toMillis(allowed.endTime ?? allowed.end);
      const start = Math.max(aStart, bStart);
      const end = Math.min(aEnd, bEnd);
      if (end > start) {
        result.push({
          startTime: new Date(start).toISOString(),
          endTime: new Date(end).toISOString(),
        });
      }
    }
  }
  return result;
};

module.exports = {
  clipIntervals,
  getWorkingHourIntervals,
  hasAllRequiredSkills,
  intersectIntervals,
  intervalsOverlap,
  mergeIntervals,
  subtractAvailabilityWindows,
  subtractIntervals,
  toMillis,
};
