import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { api, ApiError, configureApiAuth } from "../src/api/client.js";
import { handleMockRequest } from "../src/mocks/mockServer.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };
}

function makeMockToken(userId, role) {
  return `mock-token-${userId}-${role}`;
}

const originalFetch = globalThis.fetch;
const originalSessionStorage = globalThis.sessionStorage;

beforeEach(() => {
  globalThis.sessionStorage = createMemoryStorage();
  configureApiAuth({
    getToken: () => makeMockToken(3, "coordinator"),
    onUnauthorized: () => {},
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalSessionStorage === undefined) {
    delete globalThis.sessionStorage;
  } else {
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test("client normalizes generate and retrieval responses and handles 404 DRAFT_NOT_FOUND", async () => {
  const seen = [];
  globalThis.fetch = async (url, options) => {
    seen.push({ url, options });
    if (url.endsWith("/api/events/5/schedules/latest")) {
      return new Response(
        JSON.stringify({
          error: {
            code: "DRAFT_NOT_FOUND",
            message: "No draft schedule found for this event.",
          },
        }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/api/schedules/generate")) {
      return new Response(
        JSON.stringify({
          status: "partial",
          message: "A partial schedule was generated.",
          schedule: [
            {
              candidateId: "21",
              roundId: "screen",
              interviewerId: "2",
              roomId: "9",
              roomName: "Room Alpha",
              startTime: "2027-01-04T09:00:00.000Z",
              endTime: "2027-01-04T09:30:00.000Z",
            },
          ],
          unscheduled: [
            {
              candidateId: "22",
              roundId: "screen",
              reasonCode: "NO_AVAILABILITY",
              message: "No availability.",
            },
          ],
          errors: [],
          scheduleId: "10",
          eventId: "5",
          version: 1,
          draftStatus: "draft",
          createdAt: "2027-01-04T08:00:00.000Z",
          updatedAt: "2027-01-04T08:00:00.000Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/api/schedules/10")) {
      return new Response(
        JSON.stringify({
          schedule: {
            id: "10",
            eventId: "5",
            version: 1,
            status: "draft",
            solverStatus: "partial",
            message: "A partial schedule was generated.",
            assignments: [
              {
                id: "1",
                scheduleId: "10",
                eventId: "5",
                roundId: "screen",
                candidateId: "21",
                interviewerId: "2",
                availabilityId: "101",
                roomId: "9",
                roomName: "Room Alpha",
                startTime: "2027-01-04T09:00:00.000Z",
                endTime: "2027-01-04T09:30:00.000Z",
              },
            ],
            unscheduled: [
              {
                candidateId: "22",
                roundId: "screen",
                reasonCode: "NO_AVAILABILITY",
                message: "No availability.",
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const missing = await api.getLatestDraftSchedule("5");
  assert.equal(missing.schedule, null);

  const generated = await api.generateSchedule("5");
  assert.equal(generated.scheduleId, "10");
  assert.equal(generated.version, 1);
  assert.equal(generated.draftStatus, "draft");
  assert.equal(generated.status, "partial");
  assert.equal(generated.schedule[0].roomName, "Room Alpha");

  const fetched = await api.getScheduleById("10");
  assert.equal(fetched.schedule.scheduleId, "10");
  assert.equal(fetched.schedule.draftStatus, "draft");
  assert.equal(fetched.schedule.status, "partial");
  assert.equal(fetched.schedule.schedule.length, 1);
  assert.equal(fetched.schedule.schedule[0].roomId, "9");
  assert.equal(fetched.schedule.unscheduled.length, 1);
});

test("client publishSchedule sends empty body and preserves structured 409 conflicts", async () => {
  let seenOptions;
  globalThis.fetch = async (_url, options) => {
    seenOptions = options;
    return new Response(
      JSON.stringify({
        error: {
          code: "PUBLISH_CONFLICT",
          message: "Schedule draft is no longer valid and could not be published.",
          conflicts: [
            {
              assignmentId: "1",
              candidateId: "21",
              interviewerId: "2",
              roundId: "screen",
              code: "ROOM_BOOKING_CONFLICT",
              message: "Room has a conflicting confirmed booking.",
            },
          ],
        },
      }),
      { status: 409, headers: { "Content-Type": "application/json" } }
    );
  };

  await assert.rejects(
    () => api.publishSchedule("10"),
    (err) =>
      err instanceof ApiError &&
      err.status === 409 &&
      err.code === "PUBLISH_CONFLICT" &&
      err.conflicts.length === 1 &&
      err.conflicts[0].code === "ROOM_BOOKING_CONFLICT"
  );
  assert.equal(seenOptions.method, "POST");
  assert.equal(seenOptions.body, undefined);
});

test("mockServer supports full draft, history, discard, conflict, and publish workflow", async () => {
  const authHeader = { Authorization: `Bearer ${makeMockToken(3, "coordinator")}` };

  // 1. Missing draft initially
  const missingRes = await handleMockRequest("/api/events/1/schedules/latest", {
    method: "GET",
    headers: authHeader,
  });
  assert.equal(missingRes.status, 404);
  assert.equal((await missingRes.json()).error.code, "DRAFT_NOT_FOUND");

  // 2. Generate v1 draft
  const gen1Res = await handleMockRequest("/api/schedules/generate", {
    method: "POST",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({ eventId: "1" }),
  });
  assert.equal(gen1Res.status, 200);
  const gen1 = await gen1Res.json();
  assert.equal(gen1.version, 1);
  assert.equal(gen1.draftStatus, "draft");

  // 3. Retrieve latest draft
  const latestRes = await handleMockRequest("/api/events/1/schedules/latest", {
    method: "GET",
    headers: authHeader,
  });
  assert.equal(latestRes.status, 200);
  assert.equal((await latestRes.json()).schedule.id, gen1.scheduleId);

  // 4. Discard v1 draft
  const discardRes = await handleMockRequest(`/api/schedules/${gen1.scheduleId}`, {
    method: "DELETE",
    headers: authHeader,
  });
  assert.equal(discardRes.status, 200);
  assert.equal((await discardRes.json()).schedule.status, "discarded");

  // 5. Generate v2 draft, simulate publish conflict, then publish cleanly
  const gen2Res = await handleMockRequest("/api/schedules/generate", {
    method: "POST",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({ eventId: "1" }),
  });
  const gen2 = await gen2Res.json();
  assert.equal(gen2.version, 2);

  globalThis.sessionStorage.setItem("trialkeeper_mock_publish_conflict", "1");
  const conflictRes = await handleMockRequest(
    `/api/schedules/${gen2.scheduleId}/publish`,
    { method: "POST", headers: authHeader }
  );
  assert.equal(conflictRes.status, 409);
  const conflictBody = await conflictRes.json();
  assert.equal(conflictBody.error.code, "PUBLISH_CONFLICT");
  assert.equal(conflictBody.error.conflicts.length, 1);

  globalThis.sessionStorage.removeItem("trialkeeper_mock_publish_conflict");
  const pubRes = await handleMockRequest(
    `/api/schedules/${gen2.scheduleId}/publish`,
    { method: "POST", headers: authHeader }
  );
  assert.equal(pubRes.status, 200);
  const pubBody = await pubRes.json();
  assert.equal(pubBody.schedule.status, "published");
  assert.ok(pubBody.bookings.length > 0);

  // 6. History contains v2 (published) and v1 (discarded)
  const histRes = await handleMockRequest("/api/events/1/schedules", {
    method: "GET",
    headers: authHeader,
  });
  assert.equal(histRes.status, 200);
  const hist = await histRes.json();
  assert.deepEqual(
    hist.schedules.map((s) => ({ version: s.version, status: s.status })),
    [
      { version: 2, status: "published" },
      { version: 1, status: "discarded" },
    ]
  );

  // 7. Older discarded version remains inspectable by ID
  const oldRes = await handleMockRequest(`/api/schedules/${gen1.scheduleId}`, {
    method: "GET",
    headers: authHeader,
  });
  assert.equal(oldRes.status, 200);
  assert.equal((await oldRes.json()).schedule.status, "discarded");
});
