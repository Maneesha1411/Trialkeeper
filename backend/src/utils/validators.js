const MAX_BIGINT = 9223372036854775807n;
const MAX_INTEGER = 2147483647n;

const isValidPositiveBigInt = (value) => {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return false;
  }
  try {
    return BigInt(value) <= MAX_BIGINT;
  } catch {
    return false;
  }
};

const isValidPositiveInt = (value) => {
  const text = typeof value === "number" && Number.isSafeInteger(value)
    ? String(value)
    : value;
  if (typeof text !== "string" || !/^[1-9]\d*$/.test(text)) {
    return false;
  }
  try {
    return BigInt(text) <= MAX_INTEGER;
  } catch {
    return false;
  }
};

const isValidTimestamp = (value) => {
  if (typeof value !== "string") {
    return false;
  }

  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/
  );

  if (!match) {
    return false;
  }

  const [, year, month, day, hour, minute, second = "0", timezone, , offsetHour, offsetMinute] =
    match;
  const numericYear = Number(year);
  const numericMonth = Number(month);
  const isLeapYear =
    numericYear % 4 === 0 &&
    (numericYear % 100 !== 0 || numericYear % 400 === 0);
  const daysInMonth = [
    31,
    isLeapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ][numericMonth - 1];

  if (
    numericMonth < 1 ||
    numericMonth > 12 ||
    Number(day) < 1 ||
    Number(day) > daysInMonth ||
    Number(hour) > 23 ||
    Number(minute) > 59 ||
    Number(second) > 59
  ) {
    return false;
  }

  if (
    timezone !== "Z" &&
    (Number(offsetHour) > 23 || Number(offsetMinute) > 59)
  ) {
    return false;
  }

  return !Number.isNaN(Date.parse(value));
};

module.exports = {
  MAX_BIGINT,
  MAX_INTEGER,
  isValidPositiveBigInt,
  isValidPositiveInt,
  isValidTimestamp,
};
