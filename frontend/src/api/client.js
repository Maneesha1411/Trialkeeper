const API_BASE_URL = (
  import.meta.env?.VITE_API_URL || "http://localhost:5000"
).replace(/\/+$/, "");

export const USE_MOCKS = import.meta.env?.VITE_USE_MOCKS === "true";

let getTokenFn = () => null;
let onUnauthorizedFn = () => {};

export function configureApiAuth({ getToken, onUnauthorized }) {
  getTokenFn = getToken;
  onUnauthorizedFn = onUnauthorized;
}

export class ApiError extends Error {
  constructor(
    message,
    {
      status = null,
      code = null,
      path = null,
      conflicts = [],
      isNetworkError = false,
    } = {}
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.path = path;
    this.conflicts = Array.isArray(conflicts) ? conflicts : [];
    this.isNetworkError = isNetworkError;
  }
}

/**
 * Normalizes all backend error response shapes into one user-facing message:
 * - { message }
 * - { error: { code, message } }
 * - { status: "error", message, errors: [{ code, message, path }] }
 * - { error: "..." }
 */
export function extractErrorMessage(data, fallbackStatus) {
  if (!data || typeof data !== "object") {
    return fallbackStatus
      ? `Request failed with status ${fallbackStatus}.`
      : "An unexpected error occurred.";
  }

  if (typeof data.message === "string" && data.message.trim()) {
    return data.message;
  }

  if (
    data.error &&
    typeof data.error === "object" &&
    typeof data.error.message === "string" &&
    data.error.message.trim()
  ) {
    return data.error.message;
  }

  if (typeof data.error === "string" && data.error.trim()) {
    return data.error;
  }

  if (Array.isArray(data.errors) && data.errors.length > 0) {
    const first = data.errors[0];
    if (first && typeof first.message === "string" && first.message.trim()) {
      return first.message;
    }
  }

  return fallbackStatus
    ? `Request failed with status ${fallbackStatus}.`
    : "An unexpected error occurred.";
}

/**
 * Converts backend user objects (which may use snake_case `skill_tags`)
 * into one consistent frontend shape using `skillTags`.
 */
export function normalizeUser(user) {
  if (!user) return null;
  const rawTags = Array.isArray(user.skillTags)
    ? user.skillTags
    : Array.isArray(user.skill_tags)
      ? user.skill_tags
      : [];

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    skillTags: rawTags,
  };
}

export function normalizeAvailability(slot) {
  if (!slot) return null;
  return {
    id: slot.id,
    startTime: slot.startTime ?? slot.start_time,
    endTime: slot.endTime ?? slot.end_time,
    createdAt: slot.createdAt ?? slot.created_at,
  };
}

// Temporary helper until the backend returns plain YYYY-MM-DD strings
// instead of ISO timestamps for startDate and endDate.
export function formatEventDate(value, timeZone) {
  if (typeof value !== "string") return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  if (timeZone) {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(parsed);
    } catch {
      // Fall back to local date if timeZone is invalid.
    }
  }
  const pad = (n) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(
    parsed.getDate()
  )}`;
}

export function normalizeEvent(event) {
  if (!event) return null;
  return {
    ...event,
    id: String(event.id),
    startDate: formatEventDate(event.startDate, event.timeZone),
    endDate: formatEventDate(event.endDate, event.timeZone),
  };
}

export function normalizeScheduleMetadata(schedule) {
  if (!schedule) return null;
  const id = schedule.id ?? schedule.scheduleId;
  return {
    id: id !== undefined && id !== null ? String(id) : null,
    scheduleId: id !== undefined && id !== null ? String(id) : null,
    eventId:
      schedule.eventId !== undefined && schedule.eventId !== null
        ? String(schedule.eventId)
        : null,
    version: Number(schedule.version ?? 1),
    draftStatus: schedule.status ?? schedule.draftStatus ?? "draft",
    solverStatus: schedule.solverStatus ?? schedule.status ?? "success",
    message: schedule.message ?? "",
    createdBy: schedule.createdBy ?? null,
    publishedBy: schedule.publishedBy ?? null,
    publishedAt: schedule.publishedAt ?? null,
    createdAt: schedule.createdAt ?? null,
    updatedAt: schedule.updatedAt ?? null,
  };
}

export function normalizeScheduleDraft(raw) {
  if (!raw) return null;
  // Handle both POST /api/schedules/generate (top-level schedule/unscheduled)
  // and GET /api/schedules/:id | /latest (schedule.assignments/unscheduled).
  const isGenerateShape =
    Array.isArray(raw.schedule) || raw.scheduleId !== undefined;
  const id = isGenerateShape ? raw.scheduleId : raw.id;
  const assignments = isGenerateShape
    ? raw.schedule || []
    : raw.assignments || [];
  const draftStatus = isGenerateShape
    ? raw.draftStatus ?? "draft"
    : raw.status ?? "draft";
  const solverStatus = isGenerateShape
    ? raw.status ?? "success"
    : raw.solverStatus ?? "success";

  return {
    id: id !== undefined && id !== null ? String(id) : null,
    scheduleId: id !== undefined && id !== null ? String(id) : null,
    eventId:
      raw.eventId !== undefined && raw.eventId !== null
        ? String(raw.eventId)
        : null,
    version: Number(raw.version ?? 1),
    draftStatus,
    status: solverStatus,
    solverStatus,
    message: raw.message ?? "",
    schedule: assignments.map((item) => ({
      ...item,
      candidateId: String(item.candidateId),
      interviewerId: String(item.interviewerId),
      roomId:
        item.roomId !== undefined && item.roomId !== null
          ? String(item.roomId)
          : null,
      roomName: item.roomName ?? null,
      interviewerName: item.interviewerName ?? null,
    })),
    unscheduled: Array.isArray(raw.unscheduled) ? raw.unscheduled : [],
    errors: Array.isArray(raw.errors) ? raw.errors : [],
    diagnostics:
      raw.diagnostics && typeof raw.diagnostics === "object"
        ? {
            summary: raw.diagnostics.summary ?? null,
            interviews: Array.isArray(raw.diagnostics.interviews)
              ? raw.diagnostics.interviews
              : [],
            execution: raw.diagnostics.execution ?? null,
          }
        : null,
    publishedBy: raw.publishedBy ?? null,
    publishedAt: raw.publishedAt ?? null,
    createdAt: raw.createdAt ?? null,
    updatedAt: raw.updatedAt ?? null,
  };
}

async function request(
  path,
  { method = "GET", body, auth = true, notFoundFallback = "" } = {}
) {
  const headers = {};
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const token = auth ? getTokenFn() : null;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const fetchOptions = {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };

  let response;
  try {
    if (USE_MOCKS) {
      const { handleMockRequest } = await import("../mocks/mockServer.js");
      response = await handleMockRequest(path, fetchOptions);
    } else {
      response = await fetch(`${API_BASE_URL}${path}`, fetchOptions);
    }
  } catch {
    throw new ApiError(
      "Unable to reach the server. Please check your connection and try again.",
      { isNetworkError: true }
    );
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const message =
      response.status === 404 && !data && notFoundFallback
        ? notFoundFallback
        : extractErrorMessage(data, response.status);
    const firstError =
      Array.isArray(data?.errors) && data.errors.length > 0
        ? data.errors[0]
        : null;
    const code = firstError?.code ?? data?.error?.code ?? null;
    const errorPath = firstError?.path ?? data?.error?.path ?? null;
    const conflicts = Array.isArray(data?.error?.conflicts)
      ? data.error.conflicts
      : [];

    // Log out and redirect on 401 only for authenticated requests,
    // never for wrong-password attempts on /api/auth/login.
    if (response.status === 401 && auth && token) {
      onUnauthorizedFn();
    }

    throw new ApiError(message, {
      status: response.status,
      code,
      path: errorPath,
      conflicts,
    });
  }

  return data;
}

export const api = {
  async login({ email, password }) {
    const data = await request("/api/auth/login", {
      method: "POST",
      body: { email, password },
      auth: false,
    });
    return {
      message: data.message,
      token: data.token,
      user: normalizeUser(data.user),
    };
  },

  async register({ name, email, password, role }) {
    const data = await request("/api/auth/register", {
      method: "POST",
      body: { name, email, password, role },
      auth: false,
    });
    return {
      message: data.message,
      user: normalizeUser(data.user),
    };
  },

  async getProfile() {
    const data = await request("/api/profile/me", { method: "GET" });
    return {
      user: normalizeUser(data.user),
    };
  },

  async updateProfile({ name, skillTags }) {
    const payload = {};
    if (name !== undefined) payload.name = name;
    if (skillTags !== undefined) payload.skillTags = skillTags;

    const data = await request("/api/profile/me", {
      method: "PATCH",
      body: payload,
    });
    return {
      message: data.message,
      user: normalizeUser(data.user),
    };
  },

  async getAvailability() {
    const data = await request("/api/availability", { method: "GET" });
    return {
      availability: Array.isArray(data.availability)
        ? data.availability.map(normalizeAvailability)
        : [],
    };
  },

  async createAvailability({ startTime, endTime }) {
    const data = await request("/api/availability", {
      method: "POST",
      body: { startTime, endTime },
    });
    return {
      message: data.message,
      availability: normalizeAvailability(data.availability),
    };
  },

  async deleteAvailability(id) {
    const data = await request(`/api/availability/${id}`, {
      method: "DELETE",
    });
    return {
      message: data.message,
    };
  },

  async getEvents() {
    const data = await request("/api/events", { method: "GET" });
    return {
      events: Array.isArray(data.events) ? data.events.map(normalizeEvent) : [],
    };
  },

  async getEventById(id) {
    const data = await request(`/api/events/${id}`, { method: "GET" });
    return {
      event: normalizeEvent(data.event),
    };
  },

  async createEvent(payload) {
    const data = await request("/api/events", {
      method: "POST",
      body: payload,
    });
    return {
      event: normalizeEvent(data.event),
    };
  },

  async updateEvent(id, payload) {
    const data = await request(`/api/events/${id}`, {
      method: "PATCH",
      body: payload,
    });
    return {
      event: normalizeEvent(data.event),
    };
  },

  async getWorkingHours(eventId) {
    const data = await request(`/api/events/${eventId}/working-hours`, {
      method: "GET",
    });
    return {
      workingHours: Array.isArray(data.workingHours) ? data.workingHours : [],
    };
  },

  async createWorkingHour(eventId, payload) {
    const data = await request(`/api/events/${eventId}/working-hours`, {
      method: "POST",
      body: payload,
    });
    return {
      workingHour: data.workingHour,
    };
  },

  async deleteWorkingHour(eventId, workingHourId) {
    return request(`/api/events/${eventId}/working-hours/${workingHourId}`, {
      method: "DELETE",
    });
  },

  async getRounds(eventId) {
    const data = await request(`/api/events/${eventId}/rounds`, {
      method: "GET",
    });
    return {
      rounds: Array.isArray(data.rounds) ? data.rounds : [],
    };
  },

  async createRound(eventId, payload) {
    const data = await request(`/api/events/${eventId}/rounds`, {
      method: "POST",
      body: payload,
    });
    return {
      round: data.round,
    };
  },

  async updateRound(eventId, roundId, payload) {
    const data = await request(
      `/api/events/${eventId}/rounds/${encodeURIComponent(roundId)}`,
      {
        method: "PATCH",
        body: payload,
      }
    );
    return {
      round: data.round,
    };
  },

  async deleteRound(eventId, roundId) {
    return request(
      `/api/events/${eventId}/rounds/${encodeURIComponent(roundId)}`,
      {
        method: "DELETE",
      }
    );
  },

  async getEventCandidates(eventId) {
    const data = await request(`/api/events/${eventId}/candidates`, {
      method: "GET",
    });
    return {
      candidates: Array.isArray(data.candidates) ? data.candidates : [],
    };
  },

  async enrollCandidate(eventId, candidateId) {
    return request(`/api/events/${eventId}/candidates`, {
      method: "POST",
      body: { candidateId },
    });
  },

  async removeCandidate(eventId, candidateId) {
    return request(`/api/events/${eventId}/candidates/${candidateId}`, {
      method: "DELETE",
    });
  },

  async generateSchedule(eventId) {
    const data = await request("/api/schedules/generate", {
      method: "POST",
      body: { eventId: String(eventId) },
    });
    return normalizeScheduleDraft(data);
  },

  async getLatestDraftSchedule(eventId) {
    try {
      const data = await request(
        `/api/events/${encodeURIComponent(eventId)}/schedules/latest`,
        { method: "GET" }
      );
      return {
        schedule: normalizeScheduleDraft(data.schedule),
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404 && err.code === "DRAFT_NOT_FOUND") {
        return { schedule: null };
      }
      throw err;
    }
  },

  async getEventSchedules(eventId) {
    const data = await request(
      `/api/events/${encodeURIComponent(eventId)}/schedules`,
      { method: "GET" }
    );
    return {
      schedules: Array.isArray(data.schedules)
        ? data.schedules.map(normalizeScheduleMetadata)
        : [],
    };
  },

  async getScheduleById(scheduleId) {
    const data = await request(
      `/api/schedules/${encodeURIComponent(scheduleId)}`,
      { method: "GET" }
    );
    return {
      schedule: normalizeScheduleDraft(data.schedule),
    };
  },

  async discardSchedule(scheduleId) {
    const data = await request(
      `/api/schedules/${encodeURIComponent(scheduleId)}`,
      { method: "DELETE" }
    );
    return {
      message: data.message,
      schedule: normalizeScheduleMetadata(data.schedule),
    };
  },

  async publishSchedule(scheduleId) {
    const data = await request(
      `/api/schedules/${encodeURIComponent(scheduleId)}/publish`,
      { method: "POST" }
    );
    return {
      message: data.message,
      schedule: normalizeScheduleMetadata(data.schedule),
      bookings: Array.isArray(data.bookings) ? data.bookings : [],
    };
  },

  async getAssignmentAvailableRooms(scheduleId, assignmentId) {
    const data = await request(
      `/api/schedules/${encodeURIComponent(scheduleId)}/assignments/${encodeURIComponent(
        assignmentId
      )}/available-rooms`,
      { method: "GET" }
    );
    return {
      scheduleId: String(data.scheduleId ?? scheduleId),
      assignmentId: String(data.assignmentId ?? assignmentId),
      currentRoomId:
        data.currentRoomId !== undefined && data.currentRoomId !== null
          ? String(data.currentRoomId)
          : null,
      rooms: Array.isArray(data.rooms)
        ? data.rooms.map((r) => ({
            id: String(r.id),
            name: r.name,
            location: r.location ?? "",
            capacity: Number(r.capacity ?? 1),
          }))
        : [],
    };
  },

  async updateAssignmentRoom(scheduleId, assignmentId, roomId) {
    const normalizedRoomId =
      roomId === null || roomId === undefined ? null : String(roomId);
    const data = await request(
      `/api/schedules/${encodeURIComponent(scheduleId)}/assignments/${encodeURIComponent(
        assignmentId
      )}/room`,
      {
        method: "PATCH",
        body: { roomId: normalizedRoomId },
      }
    );
    const a = data.assignment || {};
    return {
      message: data.message,
      assignment: {
        ...a,
        id: a.id !== undefined && a.id !== null ? String(a.id) : String(assignmentId),
        scheduleId:
          a.scheduleId !== undefined && a.scheduleId !== null
            ? String(a.scheduleId)
            : String(scheduleId),
        eventId:
          a.eventId !== undefined && a.eventId !== null ? String(a.eventId) : null,
        candidateId:
          a.candidateId !== undefined && a.candidateId !== null
            ? String(a.candidateId)
            : null,
        interviewerId:
          a.interviewerId !== undefined && a.interviewerId !== null
            ? String(a.interviewerId)
            : null,
        availabilityId:
          a.availabilityId !== undefined && a.availabilityId !== null
            ? String(a.availabilityId)
            : null,
        roomId:
          a.roomId !== undefined && a.roomId !== null ? String(a.roomId) : null,
        roomName: a.roomName ?? null,
        interviewerName: a.interviewerName ?? null,
      },
    };
  },

  async getCandidateAvailability(eventId) {
    const data = await request(`/api/events/${eventId}/my-availability`, {
      method: "GET",
      notFoundFallback: "Availability for candidates isn't available yet.",
    });
    return {
      availability: Array.isArray(data.availability)
        ? data.availability.map(normalizeAvailability)
        : [],
    };
  },

  async createCandidateAvailability(eventId, { startTime, endTime }) {
    const data = await request(`/api/events/${eventId}/my-availability`, {
      method: "POST",
      body: { startTime, endTime },
      notFoundFallback: "Availability for candidates isn't available yet.",
    });
    return {
      message: data.message,
      availability: normalizeAvailability(data.availability),
    };
  },

  async deleteCandidateAvailability(eventId, slotId) {
    const data = await request(
      `/api/events/${eventId}/my-availability/${slotId}`,
      {
        method: "DELETE",
        notFoundFallback: "Availability for candidates isn't available yet.",
      }
    );
    return {
      message: data.message,
    };
  },

  async getEventSlots(eventId, roundId) {
    const query = roundId ? `?roundId=${encodeURIComponent(roundId)}` : "";
    const data = await request(`/api/events/${eventId}/slots${query}`, {
      method: "GET",
      notFoundFallback: "Booking isn't available yet.",
    });
    return {
      slots: Array.isArray(data.slots)
        ? data.slots.map((s) => ({
            availabilityId: String(s.availabilityId),
            startTime: s.startTime,
            endTime: s.endTime,
          }))
        : [],
    };
  },

  async getMyBookings(status = "confirmed") {
    const data = await request(
      `/api/bookings/me?status=${encodeURIComponent(status)}`,
      {
        method: "GET",
        notFoundFallback: "Booking isn't available yet.",
      }
    );
    return {
      bookings: Array.isArray(data.bookings)
        ? data.bookings.map((b) => ({
            id: String(b.id),
            availabilityId: String(b.availabilityId),
            interviewerId: b.interviewerId,
            startTime: b.startTime,
            endTime: b.endTime,
            eventId:
              b.eventId !== undefined && b.eventId !== null
                ? String(b.eventId)
                : null,
            roundId: b.roundId ?? null,
            roomName: b.roomName ?? null,
            status: b.status || "confirmed",
            cancelledAt: b.cancelledAt ?? null,
          }))
        : [],
    };
  },

  async getInterviewerBookings(status = "all") {
    const data = await request(
      `/api/bookings/interviewer?status=${encodeURIComponent(status)}`,
      { method: "GET" }
    );
    return {
      bookings: Array.isArray(data.bookings)
        ? data.bookings.map((b) => ({
            id: String(b.id),
            availabilityId: String(b.availabilityId),
            candidateId: b.candidateId,
            candidateName: b.candidateName,
            candidateEmail: b.candidateEmail,
            startTime: b.startTime,
            endTime: b.endTime,
            eventId:
              b.eventId !== undefined && b.eventId !== null
                ? String(b.eventId)
                : null,
            roundId: b.roundId ?? null,
            roomName: b.roomName ?? null,
            status: b.status || "confirmed",
            cancelledAt: b.cancelledAt ?? null,
          }))
        : [],
    };
  },

  async getEventBookings(eventId, status = "all") {
    const data = await request(
      `/api/events/${eventId}/bookings?status=${encodeURIComponent(status)}`,
      { method: "GET" }
    );
    return {
      bookings: Array.isArray(data.bookings)
        ? data.bookings.map((b) => ({
            id: String(b.id),
            availabilityId: String(b.availabilityId),
            candidateId: b.candidateId,
            candidateName: b.candidateName,
            candidateEmail: b.candidateEmail,
            interviewerId: b.interviewerId,
            interviewerName: b.interviewerName,
            interviewerEmail: b.interviewerEmail,
            roundId: b.roundId ?? null,
            roomName: b.roomName ?? null,
            startTime: b.startTime,
            endTime: b.endTime,
            status: b.status || "confirmed",
            cancelledAt: b.cancelledAt ?? null,
          }))
        : [],
    };
  },

  async searchCandidates(query) {
    const data = await request(
      `/api/candidates?search=${encodeURIComponent(query)}`,
      { method: "GET" }
    );
    return {
      candidates: Array.isArray(data.candidates) ? data.candidates : [],
    };
  },

  async createBookingHold({
    availabilityId,
    startTime,
    endTime,
    eventId,
    roundId,
  }) {
    const data = await request("/api/bookings/holds", {
      method: "POST",
      body: {
        availabilityId: String(availabilityId),
        startTime,
        endTime,
        eventId: String(eventId),
        roundId,
      },
    });
    const rawHold = data.hold || {};
    return {
      message: data.message,
      hold: {
        holdId:
          rawHold.id !== undefined && rawHold.id !== null
            ? String(rawHold.id)
            : null,
        availabilityId: String(
          rawHold.availabilityId ?? rawHold.availability_id ?? availabilityId
        ),
        startTime: rawHold.startTime ?? rawHold.start_time ?? startTime,
        endTime: rawHold.endTime ?? rawHold.end_time ?? endTime,
        eventId: rawHold.eventId ?? rawHold.event_id ?? String(eventId),
        roundId: rawHold.roundId ?? rawHold.round_id ?? roundId,
        expiresAt: rawHold.expiresAt ?? rawHold.expires_at,
      },
    };
  },

  async releaseBookingHold(holdId) {
    return request(`/api/bookings/holds/${encodeURIComponent(holdId)}`, {
      method: "DELETE",
    });
  },

  async confirmBooking(holdId) {
    const data = await request("/api/bookings/confirm", {
      method: "POST",
      body: { holdId: String(holdId) },
    });
    const rawBooking = data.booking || {};
    return {
      message: data.message,
      booking: {
        id: String(rawBooking.id),
        availabilityId: String(
          rawBooking.availabilityId ?? rawBooking.availability_id
        ),
        candidateId: rawBooking.candidateId ?? rawBooking.candidate_id,
        createdAt: rawBooking.createdAt ?? rawBooking.created_at,
      },
    };
  },

  async cancelBooking(bookingId) {
    return request(`/api/bookings/${encodeURIComponent(bookingId)}`, {
      method: "DELETE",
    });
  },

  async getRooms() {
    const data = await request("/api/rooms", {
      method: "GET",
      notFoundFallback: "This isn't available yet.",
    });
    return {
      rooms: Array.isArray(data.rooms)
        ? data.rooms.map((r) => ({
            id: String(r.id),
            name: r.name,
            location: r.location ?? "",
            capacity: r.capacity ?? 1,
          }))
        : [],
    };
  },

  async createRoom(payload) {
    const data = await request("/api/rooms", {
      method: "POST",
      body: payload,
      notFoundFallback: "This isn't available yet.",
    });
    return { room: { ...data.room, id: String(data.room.id) } };
  },

  async updateRoom(id, payload) {
    const data = await request(`/api/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: payload,
      notFoundFallback: "This isn't available yet.",
    });
    return { room: { ...data.room, id: String(data.room.id) } };
  },

  async deleteRoom(id) {
    return request(`/api/rooms/${encodeURIComponent(id)}`, {
      method: "DELETE",
      notFoundFallback: "This isn't available yet.",
    });
  },

  async getNotifications() {
    const data = await request("/api/notifications", {
      method: "GET",
      notFoundFallback: "This isn't available yet.",
    });
    return {
      unreadCount: data.unreadCount ?? 0,
      notifications: Array.isArray(data.notifications)
        ? data.notifications.map((n) => ({
            ...n,
            id: String(n.id),
          }))
        : [],
    };
  },

  async markNotificationRead(id) {
    return request(`/api/notifications/${encodeURIComponent(id)}/read`, {
      method: "PATCH",
      notFoundFallback: "This isn't available yet.",
    });
  },

  async markAllNotificationsRead() {
    return request("/api/notifications/read-all", {
      method: "PATCH",
      notFoundFallback: "This isn't available yet.",
    });
  },
};
