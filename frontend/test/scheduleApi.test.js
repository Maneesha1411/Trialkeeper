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
              interviewerName: "Samira Khan",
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
                interviewerName: "Samira Khan",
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
  assert.equal(generated.schedule[0].interviewerName, "Samira Khan");

  const fetched = await api.getScheduleById("10");
  assert.equal(fetched.schedule.scheduleId, "10");
  assert.equal(fetched.schedule.draftStatus, "draft");
  assert.equal(fetched.schedule.status, "partial");
  assert.equal(fetched.schedule.schedule.length, 1);
  assert.equal(fetched.schedule.schedule[0].roomId, "9");
  assert.equal(fetched.schedule.schedule[0].interviewerName, "Samira Khan");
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

test("client getAssignmentAvailableRooms and updateAssignmentRoom send expected requests and preserve errors", async () => {
  const seen = [];
  globalThis.fetch = async (url, options) => {
    seen.push({ url, options });
    if (url.endsWith("/api/schedules/10/assignments/99/available-rooms")) {
      return new Response(
        JSON.stringify({
          scheduleId: "10",
          assignmentId: "99",
          currentRoomId: "2",
          rooms: [
            { id: "2", name: "Room Beta", location: "Floor 2", capacity: 4 },
            { id: "5", name: "Room Echo", location: "Floor 5", capacity: 8 },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (url.endsWith("/api/schedules/10/assignments/99/room")) {
      const parsedBody = JSON.parse(options.body);
      if (parsedBody.roomId === "3") {
        return new Response(
          JSON.stringify({
            error: {
              code: "ROOM_CONFLICT",
              message: "Selected room is not available for this interview interval.",
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      if (parsedBody.roomId === "4") {
        return new Response(
          JSON.stringify({
            error: {
              code: "SCHEDULE_NOT_EDITABLE",
              message: "Only draft schedule assignments can be edited.",
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          message: "Assignment room updated successfully.",
          assignment: {
            id: "99",
            scheduleId: "10",
            eventId: "5",
            roundId: "screen",
            candidateId: "21",
            interviewerId: "2",
            interviewerName: "Samira Khan",
            availabilityId: "101",
            roomId: parsedBody.roomId,
            roomName: parsedBody.roomId === null ? null : "Room Echo",
            startTime: "2027-01-04T09:00:00.000Z",
            endTime: "2027-01-04T09:30:00.000Z",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const avail = await api.getAssignmentAvailableRooms("10", "99");
  assert.equal(seen[0].options.method, "GET");
  assert.equal(avail.currentRoomId, "2");
  assert.equal(avail.rooms.length, 2);
  assert.equal(avail.rooms[1].id, "5");

  const updated = await api.updateAssignmentRoom("10", "99", "5");
  assert.equal(seen[1].options.method, "PATCH");
  assert.deepEqual(JSON.parse(seen[1].options.body), { roomId: "5" });
  assert.equal(updated.assignment.roomId, "5");
  assert.equal(updated.assignment.roomName, "Room Echo");
  assert.equal(updated.assignment.interviewerName, "Samira Khan");

  const cleared = await api.updateAssignmentRoom("10", "99", null);
  assert.deepEqual(JSON.parse(seen[2].options.body), { roomId: null });
  assert.equal(cleared.assignment.roomId, null);
  assert.equal(cleared.assignment.roomName, null);
  assert.equal(cleared.assignment.interviewerName, "Samira Khan");

  await assert.rejects(
    () => api.updateAssignmentRoom("10", "99", "3"),
    (err) => err instanceof ApiError && err.status === 409 && err.code === "ROOM_CONFLICT"
  );
  await assert.rejects(
    () => api.updateAssignmentRoom("10", "99", "4"),
    (err) =>
      err instanceof ApiError && err.status === 409 && err.code === "SCHEDULE_NOT_EDITABLE"
  );
});

test("mockServer enforces room availability across draft assignments, bookings, holds, and back-to-back slots", async () => {
  const authHeader = { Authorization: `Bearer ${makeMockToken(3, "coordinator")}` };

  globalThis.sessionStorage.setItem(
    "trialkeeper_mock_rooms",
    JSON.stringify([
      { id: "1", name: "Alpha", location: "F1", capacity: 4 },
      { id: "2", name: "Beta", location: "F2", capacity: 6 },
      { id: "3", name: "Gamma", location: "F3", capacity: 2 },
      { id: "4", name: "Delta", location: "F4", capacity: 8 },
    ])
  );
  globalThis.sessionStorage.setItem(
    "trialkeeper_mock_schedules",
    JSON.stringify([
      {
        id: "1",
        eventId: "1",
        version: 1,
        status: "draft",
        solverStatus: "success",
        message: "ok",
        assignments: [
          {
            id: "10",
            scheduleId: "1",
            eventId: "1",
            roundId: "screen",
            candidateId: "1",
            interviewerId: "2",
            roomId: "1",
            roomName: "Alpha",
            startTime: "2027-01-12T09:00:00.000Z",
            endTime: "2027-01-12T09:30:00.000Z",
          },
          {
            id: "11",
            scheduleId: "1",
            eventId: "1",
            roundId: "tech",
            candidateId: "4",
            interviewerId: "2",
            roomId: "2",
            roomName: "Beta",
            startTime: "2027-01-12T09:15:00.000Z",
            endTime: "2027-01-12T09:45:00.000Z",
          },
          {
            // Back-to-back [09:30, 10:00) in room 4 — allowed for [09:00, 09:30)
            id: "12",
            scheduleId: "1",
            eventId: "1",
            roundId: "final",
            candidateId: "5",
            interviewerId: "2",
            roomId: "4",
            roomName: "Delta",
            startTime: "2027-01-12T09:30:00.000Z",
            endTime: "2027-01-12T10:00:00.000Z",
          },
        ],
        unscheduled: [],
      },
      {
        id: "2",
        eventId: "1",
        version: 2,
        status: "published",
        solverStatus: "success",
        message: "ok",
        assignments: [
          {
            id: "20",
            scheduleId: "2",
            eventId: "1",
            roundId: "screen",
            candidateId: "1",
            interviewerId: "2",
            roomId: "1",
            roomName: "Alpha",
            startTime: "2027-01-13T09:00:00.000Z",
            endTime: "2027-01-13T09:30:00.000Z",
          },
        ],
        unscheduled: [],
      },
    ])
  );
  globalThis.sessionStorage.setItem(
    "trialkeeper_mock_bookings",
    JSON.stringify([
      {
        id: "50",
        roomId: "3",
        status: "confirmed",
        startTime: "2027-01-12T08:45:00.000Z",
        endTime: "2027-01-12T09:15:00.000Z",
      },
    ])
  );
  globalThis.sessionStorage.setItem(
    "trialkeeper_mock_holds",
    JSON.stringify([
      {
        id: "60",
        roomId: "4",
        startTime: "2027-01-12T08:30:00.000Z",
        endTime: "2027-01-12T09:00:00.000Z",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    ])
  );

  // Available rooms keep own room (1) and back-to-back room (4), exclude draft (2) and booking (3)
  const availRes = await handleMockRequest(
    "/api/schedules/1/assignments/10/available-rooms",
    { method: "GET", headers: authHeader }
  );
  assert.equal(availRes.status, 200);
  const availBody = await availRes.json();
  assert.deepEqual(
    availBody.rooms.map((r) => r.id),
    ["1", "4"]
  );

  // Active overlapping hold excludes room 4
  globalThis.sessionStorage.setItem(
    "trialkeeper_mock_holds",
    JSON.stringify([
      {
        id: "61",
        roomId: "4",
        startTime: "2027-01-12T09:00:00.000Z",
        endTime: "2027-01-12T09:30:00.000Z",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      },
    ])
  );
  const availAfterHold = await (
    await handleMockRequest(
      "/api/schedules/1/assignments/10/available-rooms",
      { method: "GET", headers: authHeader }
    )
  ).json();
  assert.deepEqual(
    availAfterHold.rooms.map((r) => r.id),
    ["1"]
  );

  // Clear hold, update room 10 -> 4, and verify persisted on subsequent GET /api/schedules/1
  globalThis.sessionStorage.setItem("trialkeeper_mock_holds", "[]");
  const patchRes = await handleMockRequest(
    "/api/schedules/1/assignments/10/room",
    {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: "4" }),
    }
  );
  assert.equal(patchRes.status, 200);
  const patchJson = await patchRes.json();
  assert.equal(patchJson.assignment.roomName, "Delta");
  assert.ok(patchJson.assignment.interviewerName);

  const readBack = await (
    await handleMockRequest("/api/schedules/1", {
      method: "GET",
      headers: authHeader,
    })
  ).json();
  assert.equal(readBack.schedule.assignments[0].roomId, "4");
  assert.equal(readBack.schedule.assignments[0].roomName, "Delta");
  assert.equal(
    readBack.schedule.assignments[0].interviewerName,
    patchJson.assignment.interviewerName
  );

  // Missing assignment, missing room, and non-draft schedule return expected errors
  const missingAssign = await handleMockRequest(
    "/api/schedules/1/assignments/999/room",
    {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: "1" }),
    }
  );
  assert.equal(missingAssign.status, 404);
  assert.equal((await missingAssign.json()).error.code, "ASSIGNMENT_NOT_FOUND");

  const missingRoom = await handleMockRequest(
    "/api/schedules/1/assignments/10/room",
    {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: "999" }),
    }
  );
  assert.equal(missingRoom.status, 404);
  assert.equal((await missingRoom.json()).error.code, "ROOM_NOT_FOUND");

  const nonDraft = await handleMockRequest(
    "/api/schedules/2/assignments/20/room",
    {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: null }),
    }
  );
  assert.equal(nonDraft.status, 409);
  assert.equal((await nonDraft.json()).error.code, "SCHEDULE_NOT_EDITABLE");
});

test("generate -> getScheduleById -> manual room update -> publish propagates new room to booking", async () => {
  const authHeader = { Authorization: `Bearer ${makeMockToken(3, "coordinator")}` };

  const genRes = await handleMockRequest("/api/schedules/generate", {
    method: "POST",
    headers: { ...authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({ eventId: "1" }),
  });
  assert.equal(genRes.status, 200);
  const generated = await genRes.json();

  const detailRes = await handleMockRequest(`/api/schedules/${generated.scheduleId}`, {
    method: "GET",
    headers: authHeader,
  });
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  const firstAssignment = detail.schedule.assignments[0];
  assert.match(String(firstAssignment.id), /^[1-9]\d*$/);

  const availRes = await handleMockRequest(
    `/api/schedules/${generated.scheduleId}/assignments/${firstAssignment.id}/available-rooms`,
    { method: "GET", headers: authHeader }
  );
  assert.equal(availRes.status, 200);
  const avail = await availRes.json();
  assert.ok(avail.rooms.length >= 2);
  const alternateRoom = avail.rooms.find((r) => r.id !== firstAssignment.roomId);
  assert.ok(alternateRoom);

  const patchRes = await handleMockRequest(
    `/api/schedules/${generated.scheduleId}/assignments/${firstAssignment.id}/room`,
    {
      method: "PATCH",
      headers: { ...authHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ roomId: alternateRoom.id }),
    }
  );
  assert.equal(patchRes.status, 200);

  const pubRes = await handleMockRequest(
    `/api/schedules/${generated.scheduleId}/publish`,
    { method: "POST", headers: authHeader }
  );
  assert.equal(pubRes.status, 200);
  const pubBody = await pubRes.json();
  assert.equal(pubBody.bookings[0].roomId, alternateRoom.id);
  assert.equal(pubBody.bookings[0].roomName, alternateRoom.name);
});
