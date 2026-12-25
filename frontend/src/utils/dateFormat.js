const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function parseYmd(ymd) {
  if (typeof ymd !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/**
 * Formats a plain YYYY-MM-DD date string as "11 Jan 2027" without timezone shifting.
 */
export function formatDisplayDate(ymd) {
  const parts = parseYmd(ymd);
  if (!parts) return ymd || "";
  return `${parts.day} ${MONTH_SHORT[parts.month - 1]} ${parts.year}`;
}

/**
 * Formats a plain YYYY-MM-DD date range as "11 to 15 Jan 2027" without timezone shifting.
 */
export function formatDisplayDateRange(startYmd, endYmd) {
  const start = parseYmd(startYmd);
  const end = parseYmd(endYmd);
  if (!start || !end) {
    if (startYmd && endYmd) {
      return `${formatDisplayDate(startYmd)} to ${formatDisplayDate(endYmd)}`;
    }
    return formatDisplayDate(startYmd || endYmd);
  }

  if (
    start.year === end.year &&
    start.month === end.month &&
    start.day === end.day
  ) {
    return `${start.day} ${MONTH_SHORT[start.month - 1]} ${start.year}`;
  }

  if (start.year === end.year && start.month === end.month) {
    return `${start.day} to ${end.day} ${MONTH_SHORT[start.month - 1]} ${start.year}`;
  }

  if (start.year === end.year) {
    return `${start.day} ${MONTH_SHORT[start.month - 1]} to ${end.day} ${MONTH_SHORT[end.month - 1]} ${start.year}`;
  }

  return `${start.day} ${MONTH_SHORT[start.month - 1]} ${start.year} to ${end.day} ${MONTH_SHORT[end.month - 1]} ${end.year}`;
}

/**
 * Formats an ISO timestamp's date portion as "Mon, 11 Jan 2027" (or "11 Jan 2027")
 * in the specified IANA timezone (or browser local timezone if omitted).
 */
export function formatDisplayDateFromIso(
  isoString,
  timeZone,
  { includeWeekday = true } = {}
) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString || "";
  try {
    const opts = {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "numeric",
      day: "numeric",
      ...(includeWeekday ? { weekday: "short" } : {}),
    };
    const parts = new Intl.DateTimeFormat("en-US", opts).formatToParts(date);
    const map = {};
    for (const part of parts) {
      if (part.type !== "literal") {
        map[part.type] = part.value;
      }
    }
    const monthName = MONTH_SHORT[Number(map.month) - 1];
    const dateText = `${Number(map.day)} ${monthName} ${map.year}`;
    return includeWeekday && map.weekday ? `${map.weekday}, ${dateText}` : dateText;
  } catch {
    return formatDisplayDate(String(isoString).slice(0, 10));
  }
}

/**
 * Formats an ISO timestamp as "24 Dec 2026, 1:30 PM" in the browser's local timezone.
 */
export function formatDisplayDateTime(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString);
  const datePart = formatDisplayDateFromIso(isoString, undefined, {
    includeWeekday: false,
  });
  const timePart = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  return `${datePart}, ${timePart}`;
}
