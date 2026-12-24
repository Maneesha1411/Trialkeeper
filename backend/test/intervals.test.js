const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  clipIntervals,
  intervalsOverlap,
  mergeIntervals,
  parseTimestampMicros,
  roundIntervalInwardToMs,
  roundIntervalOutwardToMs,
  subtractAvailabilityWindows,
  subtractIntervals,
} = require("../src/utils/intervals");

const t = (hhmm) => `2027-03-10T${hhmm}:00.000Z`;

test("intervalsOverlap uses half-open [start, end) semantics", () => {
  assert.equal(
    intervalsOverlap({ startTime: t("09:00"), endTime: t("10:00") }, { startTime: t("10:00"), endTime: t("11:00") }),
    false
  );
  assert.equal(
    intervalsOverlap({ startTime: t("09:00"), endTime: t("10:01") }, { startTime: t("10:00"), endTime: t("11:00") }),
    true
  );
  assert.equal(
    intervalsOverlap({ startTime: t("09:30"), endTime: t("10:00") }, { startTime: t("09:00"), endTime: t("11:00") }),
    true
  );
});

test("mergeIntervals merges overlapping and adjacent intervals", () => {
  const merged = mergeIntervals([
    { startTime: t("10:00"), endTime: t("11:00") },
    { startTime: t("09:00"), endTime: t("10:00") },
    { startTime: t("10:30"), endTime: t("12:00") },
    { startTime: t("13:00"), endTime: t("14:00") },
  ]);
  assert.deepEqual(merged, [
    { startTime: t("09:00"), endTime: t("12:00") },
    { startTime: t("13:00"), endTime: t("14:00") },
  ]);
});

test("clipIntervals clips to inclusive range bounds and drops empty intervals", () => {
  const clipped = clipIntervals(
    [
      { startTime: t("07:00"), endTime: t("08:00") },
      { startTime: t("08:00"), endTime: t("10:00") },
      { startTime: t("11:00"), endTime: t("13:00") },
    ],
    t("09:00"),
    t("12:00")
  );
  assert.deepEqual(clipped, [
    { startTime: t("09:00"), endTime: t("10:00") },
    { startTime: t("11:00"), endTime: t("12:00") },
  ]);
});

test("subtractIntervals handles start, middle, end, full, and buffered blocks", () => {
  const base = [{ startTime: t("09:00"), endTime: t("13:00") }];

  assert.deepEqual(
    subtractIntervals(base, [{ startTime: t("09:00"), endTime: t("10:00") }]),
    [{ startTime: t("10:00"), endTime: t("13:00") }]
  );
  assert.deepEqual(
    subtractIntervals(base, [{ startTime: t("10:00"), endTime: t("11:00") }]),
    [
      { startTime: t("09:00"), endTime: t("10:00") },
      { startTime: t("11:00"), endTime: t("13:00") },
    ]
  );
  assert.deepEqual(
    subtractIntervals(base, [{ startTime: t("12:00"), endTime: t("13:00") }]),
    [{ startTime: t("09:00"), endTime: t("12:00") }]
  );
  assert.deepEqual(
    subtractIntervals(base, [{ startTime: t("09:00"), endTime: t("13:00") }]),
    []
  );
  assert.deepEqual(
    subtractIntervals(base, [{ startTime: t("10:00"), endTime: t("11:00") }], 15),
    [
      { startTime: t("09:00"), endTime: t("09:45") },
      { startTime: t("11:15"), endTime: t("13:00") },
    ]
  );
});

test("subtractAvailabilityWindows splits windows, clips, and filters by minDurationMinutes", () => {
  const blocked = new Map([
    [
      "31",
      [
        { startTime: t("09:30"), endTime: t("10:00") },
        { startTime: t("10:15"), endTime: t("11:00") },
      ],
    ],
  ]);

  const slots = subtractAvailabilityWindows(
    [
      {
        availabilityId: "55",
        interviewerId: "31",
        startTime: t("08:00"),
        endTime: t("12:00"),
      },
    ],
    blocked,
    {
      rangeStart: t("09:00"),
      rangeEnd: t("12:00"),
      minDurationMinutes: 30,
    }
  );

  // 09:00-09:30 (30m kept), 10:00-10:15 (15m dropped), 11:00-12:00 (60m kept)
  assert.deepEqual(slots, [
    { availabilityId: "55", startTime: t("09:00"), endTime: t("09:30") },
    { availabilityId: "55", startTime: t("11:00"), endTime: t("12:00") },
  ]);
});

test("parseTimestampMicros handles PostgreSQL text offsets and rejects invalid dates", () => {
  const pgUtc = parseTimestampMicros("2027-01-04 09:00:00.0005+00");
  const isoIst = parseTimestampMicros("2027-01-04T14:30:00.000500+05:30");
  assert.equal(pgUtc, isoIst);
  assert.equal(parseTimestampMicros("2027-02-30 09:00:00+00"), null);
  assert.equal(parseTimestampMicros("not-a-timestamp"), null);
});

test("roundIntervalInwardToMs shrinks availability inward and drops sub-millisecond ranges", () => {
  assert.deepEqual(
    roundIntervalInwardToMs(
      "2027-01-04 09:00:00.0005+00",
      "2027-01-04 12:00:00.0008+00"
    ),
    {
      startTime: "2027-01-04T09:00:00.001Z",
      endTime: "2027-01-04T12:00:00.000Z",
    }
  );
  // Exact whole-millisecond bounds stay unchanged.
  assert.deepEqual(
    roundIntervalInwardToMs(
      "2027-01-04 09:00:00.123+00",
      "2027-01-04 09:30:00.456+00"
    ),
    {
      startTime: "2027-01-04T09:00:00.123Z",
      endTime: "2027-01-04T09:30:00.456Z",
    }
  );
  // Entirely sub-millisecond interval shrinks to empty and is dropped.
  assert.equal(
    roundIntervalInwardToMs(
      "2027-01-04 09:00:00.0001+00",
      "2027-01-04 09:00:00.0009+00"
    ),
    null
  );
});

test("roundIntervalOutwardToMs expands blocked conflicts outward to preserve overlap protection", () => {
  assert.deepEqual(
    roundIntervalOutwardToMs(
      "2027-01-04 09:30:00.0005+00",
      "2027-01-04 10:00:00.0001+00"
    ),
    {
      startTime: "2027-01-04T09:30:00.000Z",
      endTime: "2027-01-04T10:00:00.001Z",
    }
  );
});
