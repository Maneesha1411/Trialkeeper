import {
  createInitialAvailability,
  createInitialBookings,
  createInitialCandidateAvailability,
  createInitialEnrollments,
  createInitialEvents,
  createInitialEventSlots,
  createInitialRounds,
  createInitialWorkingHours,
  DEMO_USERS,
} from "./mockData";

const STORAGE_KEY = "trialkeeper_mock_users";
const AVAILABILITY_STORAGE_KEY = "trialkeeper_mock_availability";
const CANDIDATE_AVAILABILITY_STORAGE_KEY =
  "trialkeeper_mock_candidate_availability";
const EVENT_SLOTS_STORAGE_KEY = "trialkeeper_mock_event_slots";
const HOLDS_STORAGE_KEY = "trialkeeper_mock_holds";
const BOOKINGS_STORAGE_KEY = "trialkeeper_mock_bookings";
const EVENTS_STORAGE_KEY = "trialkeeper_mock_events";
const WORKING_HOURS_STORAGE_KEY = "trialkeeper_mock_working_hours";
const ROUNDS_STORAGE_KEY = "trialkeeper_mock_rounds";
const ENROLLMENTS_STORAGE_KEY = "trialkeeper_mock_enrollments";

function loadUsers() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // Ignore storage errors and fall back to default demo users.
  }
  return DEMO_USERS.map((u) => ({ ...u, skill_tags: [...u.skill_tags] }));
}

function saveUsers(users) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(users));
  } catch {
    // Ignore storage errors.
  }
}

function loadAvailability() {
  try {
    const raw = sessionStorage.getItem(AVAILABILITY_STORAGE_KEY);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // Ignore storage errors and fall back to initial demo slots.
  }
  const initial = createInitialAvailability();
  saveAvailability(initial);
  return initial;
}

function saveAvailability(slots) {
  try {
    sessionStorage.setItem(AVAILABILITY_STORAGE_KEY, JSON.stringify(slots));
  } catch {
    // Ignore storage errors.
  }
}

function loadCollection(key, initializer) {
  try {
    const raw = sessionStorage.getItem(key);
    if (raw) {
      return JSON.parse(raw);
    }
  } catch {
    // Ignore storage errors.
  }
  const initial = initializer();
  saveCollection(key, initial);
  return initial;
}

function saveCollection(key, items) {
  try {
    sessionStorage.setItem(key, JSON.stringify(items));
  } catch {
    // Ignore storage errors.
  }
}

function eventError(status, code, message) {
  return jsonResponse(status, { error: { code, message } });
}

const WEEKDAYS = new Set([
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
  "SUNDAY",
]);

function isValidEventDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isValidTimeZone(value) {
  if (typeof value !== "string" || !value.trim()) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.trim() });
    return true;
  } catch {
    return false;
  }
}

function validateEventValues(values) {
  if (typeof values.name !== "string" || !values.name.trim()) {
    return "name must be a non-empty string.";
  }
  if (!isValidTimeZone(values.timeZone)) {
    return "timeZone must be a valid IANA timezone.";
  }
  if (!isValidEventDate(values.startDate) || !isValidEventDate(values.endDate)) {
    return "startDate and endDate must be valid dates in YYYY-MM-DD format.";
  }
  if (values.endDate < values.startDate) {
    return "endDate must be on or after startDate.";
  }
  if (
    !Number.isInteger(values.candidateBufferMinutes) ||
    values.candidateBufferMinutes < 0
  ) {
    return "candidateBufferMinutes must be a non-negative integer.";
  }
  if (
    !Number.isInteger(values.interviewerBufferMinutes) ||
    values.interviewerBufferMinutes < 0
  ) {
    return "interviewerBufferMinutes must be a non-negative integer.";
  }
  return null;
}

function parseHhMm(value) {
  if (
    typeof value !== "string" ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(value)
  ) {
    return null;
  }
  const [h, m, s = "0"] = value.split(":");
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

const ISO_WITH_TZ_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

function isValidTimestamp(value) {
  if (typeof value !== "string" || !ISO_WITH_TZ_REGEX.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function toPublicSlot(slot) {
  return {
    id: slot.id,
    start_time: slot.start_time,
    end_time: slot.end_time,
    created_at: slot.created_at,
  };
}

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function delay(ms = 180) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMockToken(user) {
  return `mock-token-${user.id}-${user.role}`;
}

function parseMockToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.slice("Bearer ".length).trim();
  const match = /^mock-token-(\d+)-(candidate|interviewer|coordinator)$/.exec(
    token
  );
  if (!match) {
    return null;
  }
  return { userId: Number(match[1]), role: match[2] };
}

export async function handleMockRequest(path, options = {}) {
  await delay();

  const [pathname, queryString = ""] = path.split("?");
  const searchParams = new URLSearchParams(queryString);
  const method = (options.method || "GET").toUpperCase();
  const headers = options.headers || {};
  const body = options.body ? JSON.parse(options.body) : undefined;
  const users = loadUsers();

  if (pathname === "/api/candidates" && method === "GET") {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    if (decoded.role !== "coordinator") {
      return jsonResponse(403, {
        message: "You do not have permission to access this resource.",
      });
    }

    const rawSearch = searchParams.get("search") ?? searchParams.get("q");
    if (typeof rawSearch !== "string") {
      return eventError(
        400,
        "INVALID_SEARCH",
        "Provide a search query string of at least 2 characters."
      );
    }

    const trimmed = rawSearch.trim();
    if (trimmed.length < 2 || trimmed.length > 100) {
      return eventError(
        400,
        "INVALID_SEARCH",
        "search must be between 2 and 100 characters."
      );
    }

    const needle = trimmed.toLowerCase();
    const matches = users
      .filter(
        (u) =>
          u.role === "candidate" &&
          (u.name.toLowerCase().includes(needle) ||
            u.email.toLowerCase().includes(needle))
      )
      .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
      .slice(0, 20)
      .map(({ id, name, email }) => ({ id, name, email }));

    return jsonResponse(200, { candidates: matches });
  }

  if (path === "/api/auth/register" && method === "POST") {
    const { name, email, password, role } = body || {};

    if (
      typeof name !== "string" ||
      typeof email !== "string" ||
      typeof password !== "string" ||
      typeof role !== "string"
    ) {
      return jsonResponse(400, {
        message: "Name, email, password, and role are required.",
      });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return jsonResponse(400, {
        message: "Please provide a valid name and email address.",
      });
    }

    if (password.length < 8) {
      return jsonResponse(400, {
        message: "Password must be at least 8 characters long.",
      });
    }

    if (!["candidate", "interviewer"].includes(role)) {
      return jsonResponse(400, {
        message: "Role must be candidate or interviewer.",
      });
    }

    if (users.some((u) => u.email === cleanEmail)) {
      return jsonResponse(409, {
        message: "An account with this email already exists.",
      });
    }

    const newUser = {
      id: users.reduce((max, u) => Math.max(max, u.id), 0) + 1,
      name: cleanName,
      email: cleanEmail,
      password,
      role,
      skill_tags: [],
      created_at: new Date().toISOString(),
    };

    users.push(newUser);
    saveUsers(users);

    return jsonResponse(201, {
      message: "User registered successfully.",
      user: {
        id: newUser.id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        created_at: newUser.created_at,
      },
    });
  }

  if (path === "/api/auth/login" && method === "POST") {
    const { email, password } = body || {};

    if (
      typeof email !== "string" ||
      typeof password !== "string" ||
      !email.trim() ||
      !password
    ) {
      return jsonResponse(400, {
        message: "Email and password are required.",
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const user = users.find((u) => u.email === cleanEmail);

    if (!user || user.password !== password) {
      return jsonResponse(401, {
        message: "Invalid email or password.",
      });
    }

    return jsonResponse(200, {
      message: "Login successful.",
      token: makeMockToken(user),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  }

  if (path === "/api/profile/me" && method === "GET") {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    const user = users.find((u) => u.id === decoded.userId);
    if (!user) {
      return jsonResponse(404, { message: "Profile not found." });
    }

    return jsonResponse(200, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        skill_tags: [...(user.skill_tags || [])],
      },
    });
  }

  if (path === "/api/profile/me" && method === "PATCH") {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    const updates = body;
    if (!updates || typeof updates !== "object" || Array.isArray(updates)) {
      return jsonResponse(400, {
        message: "Request body must be a JSON object.",
      });
    }

    if (Object.hasOwn(updates, "role")) {
      return jsonResponse(400, {
        message: "Role cannot be changed through the profile API.",
      });
    }

    const unsupportedFields = Object.keys(updates).filter(
      (field) => !["name", "skillTags"].includes(field)
    );
    if (unsupportedFields.length > 0) {
      return jsonResponse(400, {
        message: "Only name and skillTags can be updated.",
      });
    }

    if (Object.keys(updates).length === 0) {
      return jsonResponse(400, {
        message: "Provide name or skillTags to update.",
      });
    }

    const userIndex = users.findIndex((u) => u.id === decoded.userId);
    if (userIndex === -1) {
      return jsonResponse(404, { message: "Profile not found." });
    }

    const target = { ...users[userIndex] };

    if (Object.hasOwn(updates, "name")) {
      if (typeof updates.name !== "string" || !updates.name.trim()) {
        return jsonResponse(400, {
          message: "Name must be a non-empty string.",
        });
      }
      target.name = updates.name.trim();
    }

    if (Object.hasOwn(updates, "skillTags")) {
      if (
        !Array.isArray(updates.skillTags) ||
        updates.skillTags.length > 50 ||
        updates.skillTags.some(
          (tag) =>
            typeof tag !== "string" || !tag.trim() || tag.trim().length > 50
        )
      ) {
        return jsonResponse(400, {
          message:
            "skillTags must be an array of up to 50 non-empty strings, each at most 50 characters.",
        });
      }
      target.skill_tags = updates.skillTags.map((tag) => tag.trim());
    }

    users[userIndex] = target;
    saveUsers(users);

    return jsonResponse(200, {
      message: "Profile updated successfully.",
      user: {
        id: target.id,
        name: target.name,
        email: target.email,
        role: target.role,
        skill_tags: [...target.skill_tags],
      },
    });
  }

  if (path.startsWith("/api/availability")) {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    if (decoded.role !== "interviewer") {
      return jsonResponse(403, {
        message: "You do not have permission to access this resource.",
      });
    }

    const slots = loadAvailability();

    if (path === "/api/availability" && method === "GET") {
      const ownSlots = slots
        .filter((s) => s.interviewer_id === decoded.userId)
        .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
        .map(toPublicSlot);

      return jsonResponse(200, { availability: ownSlots });
    }

    if (path === "/api/availability" && method === "POST") {
      const { startTime, endTime } = body || {};
      const requestFields =
        body && typeof body === "object" ? Object.keys(body) : [];

      if (
        !body ||
        typeof body !== "object" ||
        Array.isArray(body) ||
        requestFields.some((f) => !["startTime", "endTime"].includes(f))
      ) {
        return jsonResponse(400, {
          message: "Request body must contain only startTime and endTime.",
        });
      }

      if (!isValidTimestamp(startTime) || !isValidTimestamp(endTime)) {
        return jsonResponse(400, {
          message:
            "startTime and endTime must be valid ISO 8601 timestamps with a timezone.",
        });
      }

      const startMs = Date.parse(startTime);
      const endMs = Date.parse(endTime);
      if (endMs <= startMs) {
        return jsonResponse(400, {
          message: "endTime must be later than startTime.",
        });
      }

      const overlaps = slots.some(
        (s) =>
          s.interviewer_id === decoded.userId &&
          Date.parse(s.start_time) < endMs &&
          Date.parse(s.end_time) > startMs
      );
      if (overlaps) {
        return jsonResponse(409, {
          message: "This availability overlaps an existing slot.",
        });
      }

      const newSlot = {
        id: slots.reduce((max, s) => Math.max(max, s.id), 0) + 1,
        interviewer_id: decoded.userId,
        start_time: startTime,
        end_time: endTime,
        created_at: new Date().toISOString(),
        hasBooking: false,
      };

      slots.push(newSlot);
      saveAvailability(slots);

      return jsonResponse(201, {
        message: "Availability created successfully.",
        availability: toPublicSlot(newSlot),
      });
    }

    const deleteMatch = /^\/api\/availability\/([^/]+)$/.exec(path);
    if (deleteMatch && method === "DELETE") {
      const idParam = deleteMatch[1];
      if (!/^[1-9]\d*$/.test(idParam)) {
        return jsonResponse(400, {
          message: "Availability id must be a positive integer.",
        });
      }

      const slotId = Number(idParam);
      const slotIndex = slots.findIndex(
        (s) =>
          s.id === slotId &&
          s.interviewer_id === decoded.userId &&
          Date.parse(s.start_time) > Date.now()
      );

      if (slotIndex === -1) {
        return jsonResponse(404, {
          message: "Future availability slot not found.",
        });
      }

      if (slots[slotIndex].hasBooking) {
        return jsonResponse(409, {
          message:
            "Availability with an active hold or confirmed booking cannot be deleted.",
        });
      }

      slots.splice(slotIndex, 1);
      saveAvailability(slots);

      return jsonResponse(200, {
        message: "Availability deleted successfully.",
      });
    }
  }

  if (path.startsWith("/api/events")) {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    const events = loadCollection(EVENTS_STORAGE_KEY, createInitialEvents);
    const workingHours = loadCollection(
      WORKING_HOURS_STORAGE_KEY,
      createInitialWorkingHours
    );
    const rounds = loadCollection(ROUNDS_STORAGE_KEY, createInitialRounds);
    const enrollments = loadCollection(
      ENROLLMENTS_STORAGE_KEY,
      createInitialEnrollments
    );

    if (path === "/api/events" && method === "GET") {
      if (decoded.role === "coordinator") {
        const list = events
          .filter((e) => e.coordinatorId === decoded.userId)
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        return jsonResponse(200, { events: list });
      }
      if (decoded.role === "candidate") {
        const enrolledEventIds = new Set(
          enrollments
            .filter((en) => en.candidateId === decoded.userId)
            .map((en) => en.eventId)
        );
        const list = events
          .filter((e) => e.isActive && enrolledEventIds.has(e.id))
          .sort((a, b) => a.startDate.localeCompare(b.startDate));
        return jsonResponse(200, { events: list });
      }
      return eventError(403, "FORBIDDEN", "You cannot view events.");
    }

    if (path === "/api/events" && method === "POST") {
      if (decoded.role !== "coordinator") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const values = {
        name: body?.name,
        timeZone: body?.timeZone,
        startDate: body?.startDate,
        endDate: body?.endDate,
        candidateBufferMinutes: body?.candidateBufferMinutes ?? 0,
        interviewerBufferMinutes: body?.interviewerBufferMinutes ?? 0,
      };
      const err = validateEventValues(values);
      if (err) {
        return eventError(400, "INVALID_EVENT", err);
      }
      const nextId = String(
        events.reduce((max, e) => Math.max(max, Number(e.id)), 0) + 1
      );
      const created = {
        id: nextId,
        coordinatorId: decoded.userId,
        name: values.name.trim(),
        timeZone: values.timeZone.trim(),
        startDate: values.startDate,
        endDate: values.endDate,
        candidateBufferMinutes: values.candidateBufferMinutes,
        interviewerBufferMinutes: values.interviewerBufferMinutes,
        isActive: true,
        createdAt: new Date().toISOString(),
      };
      events.push(created);
      saveCollection(EVENTS_STORAGE_KEY, events);
      return jsonResponse(201, { event: created });
    }

    const eventMatch = /^\/api\/events\/([^/]+)$/.exec(path);
    if (eventMatch) {
      const eventId = eventMatch[1];
      let index = -1;
      if (decoded.role === "coordinator") {
        index = events.findIndex(
          (e) => e.id === eventId && e.coordinatorId === decoded.userId
        );
      } else if (decoded.role === "candidate") {
        const isEnrolled = enrollments.some(
          (en) => en.eventId === eventId && en.candidateId === decoded.userId
        );
        if (isEnrolled) {
          index = events.findIndex((e) => e.id === eventId && e.isActive);
        }
      } else {
        return eventError(403, "FORBIDDEN", "You cannot view this event.");
      }

      if (index === -1) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      if (method === "GET") {
        return jsonResponse(200, { event: events[index] });
      }

      if (method === "PATCH") {
        if (decoded.role !== "coordinator") {
          return jsonResponse(403, {
            message: "You do not have permission to access this resource.",
          });
        }
        const current = events[index];
        const merged = {
          name: Object.hasOwn(body || {}, "name") ? body.name : current.name,
          timeZone: Object.hasOwn(body || {}, "timeZone")
            ? body.timeZone
            : current.timeZone,
          startDate: Object.hasOwn(body || {}, "startDate")
            ? body.startDate
            : current.startDate,
          endDate: Object.hasOwn(body || {}, "endDate")
            ? body.endDate
            : current.endDate,
          candidateBufferMinutes: Object.hasOwn(
            body || {},
            "candidateBufferMinutes"
          )
            ? body.candidateBufferMinutes
            : current.candidateBufferMinutes,
          interviewerBufferMinutes: Object.hasOwn(
            body || {},
            "interviewerBufferMinutes"
          )
            ? body.interviewerBufferMinutes
            : current.interviewerBufferMinutes,
        };
        const err = validateEventValues(merged);
        if (err) {
          return eventError(400, "INVALID_EVENT", err);
        }
        if (
          Object.hasOwn(body || {}, "isActive") &&
          typeof body.isActive !== "boolean"
        ) {
          return eventError(
            400,
            "INVALID_EVENT",
            "isActive must be a boolean."
          );
        }

        const updated = {
          ...current,
          name: merged.name.trim(),
          timeZone: merged.timeZone.trim(),
          startDate: merged.startDate,
          endDate: merged.endDate,
          candidateBufferMinutes: merged.candidateBufferMinutes,
          interviewerBufferMinutes: merged.interviewerBufferMinutes,
          isActive: Object.hasOwn(body || {}, "isActive")
            ? body.isActive
            : current.isActive,
        };
        events[index] = updated;
        saveCollection(EVENTS_STORAGE_KEY, events);
        return jsonResponse(200, { event: updated });
      }
    }

    const whMatch = /^\/api\/events\/([^/]+)\/working-hours(?:\/([^/]+))?$/.exec(
      path
    );
    if (whMatch) {
      if (decoded.role !== "coordinator") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const eventId = whMatch[1];
      const whId = whMatch[2];
      const owned = events.some(
        (e) => e.id === eventId && e.coordinatorId === decoded.userId
      );
      if (!owned) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      if (!whId && method === "GET") {
        return jsonResponse(200, {
          workingHours: workingHours
            .filter((w) => w.eventId === eventId)
            .map(({ id, dayOfWeek, startTime, endTime }) => ({
              id,
              dayOfWeek,
              startTime,
              endTime,
            })),
        });
      }

      if (!whId && method === "POST") {
        const dayOfWeek =
          typeof body?.dayOfWeek === "string"
            ? body.dayOfWeek.toUpperCase()
            : "";
        const startSec = parseHhMm(body?.startTime);
        const endSec = parseHhMm(body?.endTime);
        if (!WEEKDAYS.has(dayOfWeek)) {
          return eventError(
            400,
            "INVALID_WORKING_HOURS",
            "dayOfWeek must be a valid weekday."
          );
        }
        if (startSec === null || endSec === null) {
          return eventError(
            400,
            "INVALID_WORKING_HOURS",
            "startTime and endTime must be valid local times in HH:MM format."
          );
        }
        if (endSec <= startSec) {
          return eventError(
            400,
            "INVALID_WORKING_HOURS",
            "endTime must be later than startTime."
          );
        }
        const nextId = String(
          workingHours.reduce((max, w) => Math.max(max, Number(w.id)), 0) + 1
        );
        const created = {
          id: nextId,
          eventId,
          dayOfWeek,
          startTime:
            body.startTime.length === 5
              ? `${body.startTime}:00`
              : body.startTime,
          endTime:
            body.endTime.length === 5 ? `${body.endTime}:00` : body.endTime,
        };
        workingHours.push(created);
        saveCollection(WORKING_HOURS_STORAGE_KEY, workingHours);
        return jsonResponse(201, {
          workingHour: {
            id: created.id,
            dayOfWeek: created.dayOfWeek,
            startTime: created.startTime,
            endTime: created.endTime,
          },
        });
      }

      if (whId && method === "DELETE") {
        const idx = workingHours.findIndex(
          (w) => w.id === whId && w.eventId === eventId
        );
        if (idx === -1) {
          return eventError(
            404,
            "WORKING_HOUR_NOT_FOUND",
            "Working hour not found."
          );
        }
        workingHours.splice(idx, 1);
        saveCollection(WORKING_HOURS_STORAGE_KEY, workingHours);
        return jsonResponse(200, {
          message: "Working hour deleted successfully.",
          workingHourId: whId,
        });
      }
    }

    const roundMatch = /^\/api\/events\/([^/]+)\/rounds(?:\/([^/]+))?$/.exec(
      path
    );
    if (roundMatch) {
      if (decoded.role !== "coordinator") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const eventId = roundMatch[1];
      const roundIdParam = roundMatch[2]
        ? decodeURIComponent(roundMatch[2])
        : null;
      const owned = events.some(
        (e) => e.id === eventId && e.coordinatorId === decoded.userId
      );
      if (!owned) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      if (!roundIdParam && method === "GET") {
        return jsonResponse(200, {
          rounds: rounds
            .filter((r) => r.eventId === eventId)
            .sort((a, b) => a.order - b.order)
            .map(({ roundId, order, durationMinutes, requiredSkills }) => ({
              roundId,
              order,
              durationMinutes,
              requiredSkills,
            })),
        });
      }

      if (!roundIdParam && method === "POST") {
        const roundId =
          typeof body?.roundId === "string" ? body.roundId.trim() : "";
        if (!roundId || roundId.length > 100) {
          return eventError(
            400,
            "INVALID_ROUND",
            "roundId must be a non-empty string of at most 100 characters."
          );
        }
        if (!Number.isInteger(body?.order) || body.order < 1) {
          return eventError(
            400,
            "INVALID_ROUND",
            "order must be a positive integer."
          );
        }
        if (
          !Number.isInteger(body?.durationMinutes) ||
          body.durationMinutes < 1
        ) {
          return eventError(
            400,
            "INVALID_ROUND",
            "durationMinutes must be a positive integer."
          );
        }
        const duplicate = rounds.some(
          (r) =>
            r.eventId === eventId &&
            (r.roundId === roundId || r.order === body.order)
        );
        if (duplicate) {
          return eventError(
            409,
            "CONFIGURATION_CONFLICT",
            "The requested event configuration conflicts with an existing entry."
          );
        }
        const created = {
          eventId,
          roundId,
          order: body.order,
          durationMinutes: body.durationMinutes,
          requiredSkills: Array.isArray(body.requiredSkills)
            ? [...new Set(body.requiredSkills.map((s) => s.trim()))]
            : [],
        };
        rounds.push(created);
        saveCollection(ROUNDS_STORAGE_KEY, rounds);
        return jsonResponse(201, {
          round: {
            roundId: created.roundId,
            order: created.order,
            durationMinutes: created.durationMinutes,
            requiredSkills: created.requiredSkills,
          },
        });
      }

      if (roundIdParam && method === "PATCH") {
        const idx = rounds.findIndex(
          (r) => r.eventId === eventId && r.roundId === roundIdParam
        );
        if (idx === -1) {
          return eventError(
            404,
            "ROUND_NOT_FOUND",
            "Interview round not found."
          );
        }
        const current = rounds[idx];
        const nextOrder = Object.hasOwn(body || {}, "order")
          ? body.order
          : current.order;
        const nextDuration = Object.hasOwn(body || {}, "durationMinutes")
          ? body.durationMinutes
          : current.durationMinutes;
        if (!Number.isInteger(nextOrder) || nextOrder < 1) {
          return eventError(
            400,
            "INVALID_ROUND",
            "order must be a positive integer."
          );
        }
        if (!Number.isInteger(nextDuration) || nextDuration < 1) {
          return eventError(
            400,
            "INVALID_ROUND",
            "durationMinutes must be a positive integer."
          );
        }
        const orderConflict = rounds.some(
          (r, i) =>
            i !== idx && r.eventId === eventId && r.order === nextOrder
        );
        if (orderConflict) {
          return eventError(
            409,
            "CONFIGURATION_CONFLICT",
            "The requested event configuration conflicts with an existing entry."
          );
        }
        const updated = {
          ...current,
          order: nextOrder,
          durationMinutes: nextDuration,
          requiredSkills: Object.hasOwn(body || {}, "requiredSkills")
            ? [...new Set(body.requiredSkills.map((s) => s.trim()))]
            : current.requiredSkills,
        };
        rounds[idx] = updated;
        saveCollection(ROUNDS_STORAGE_KEY, rounds);
        return jsonResponse(200, {
          round: {
            roundId: updated.roundId,
            order: updated.order,
            durationMinutes: updated.durationMinutes,
            requiredSkills: updated.requiredSkills,
          },
        });
      }

      if (roundIdParam && method === "DELETE") {
        const idx = rounds.findIndex(
          (r) => r.eventId === eventId && r.roundId === roundIdParam
        );
        if (idx === -1) {
          return eventError(
            404,
            "ROUND_NOT_FOUND",
            "Interview round not found."
          );
        }
        rounds.splice(idx, 1);
        saveCollection(ROUNDS_STORAGE_KEY, rounds);
        return jsonResponse(200, {
          message: "Interview round deleted successfully.",
          roundId: roundIdParam,
        });
      }
    }

    const candMatch =
      /^\/api\/events\/([^/]+)\/candidates(?:\/([^/]+))?$/.exec(path);
    if (candMatch) {
      if (decoded.role !== "coordinator") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const eventId = candMatch[1];
      const candIdParam = candMatch[2];
      const owned = events.some(
        (e) => e.id === eventId && e.coordinatorId === decoded.userId
      );
      if (!owned) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      if (!candIdParam && method === "GET") {
        const list = enrollments
          .filter((en) => en.eventId === eventId)
          .map((en) => {
            const candidate = users.find(
              (u) => u.id === en.candidateId && u.role === "candidate"
            );
            return candidate
              ? {
                  candidateId: candidate.id,
                  name: candidate.name,
                  email: candidate.email,
                  enrolledAt: en.enrolledAt,
                }
              : null;
          })
          .filter(Boolean);
        return jsonResponse(200, { candidates: list });
      }

      if (!candIdParam && method === "POST") {
        const candidateId = body?.candidateId;
        if (!Number.isSafeInteger(candidateId) || candidateId < 1) {
          return eventError(
            400,
            "INVALID_ENROLLMENT",
            "candidateId must be a positive integer."
          );
        }
        const target = users.find((u) => u.id === candidateId);
        if (!target) {
          return eventError(404, "CANDIDATE_NOT_FOUND", "Candidate not found.");
        }
        if (target.role !== "candidate") {
          return eventError(
            422,
            "USER_NOT_A_CANDIDATE",
            "Only users with the candidate role can be enrolled."
          );
        }
        if (
          enrollments.some(
            (en) => en.eventId === eventId && en.candidateId === candidateId
          )
        ) {
          return eventError(
            409,
            "CANDIDATE_ALREADY_ENROLLED",
            "This candidate is already enrolled in the event."
          );
        }
        const created = {
          eventId,
          candidateId,
          enrolledAt: new Date().toISOString(),
        };
        enrollments.push(created);
        saveCollection(ENROLLMENTS_STORAGE_KEY, enrollments);
        return jsonResponse(201, { enrollment: created });
      }

      if (candIdParam && method === "DELETE") {
        const candidateId = Number(candIdParam);
        const idx = enrollments.findIndex(
          (en) => en.eventId === eventId && en.candidateId === candidateId
        );
        if (idx === -1) {
          return eventError(
            404,
            "ENROLLMENT_NOT_FOUND",
            "Candidate is not enrolled in this event."
          );
        }
        enrollments.splice(idx, 1);
        saveCollection(ENROLLMENTS_STORAGE_KEY, enrollments);
        return jsonResponse(200, {
          message: "Candidate enrollment removed successfully.",
          eventId,
          candidateId,
        });
      }
    }

    const candAvailMatch =
      /^\/api\/events\/([^/]+)\/my-availability(?:\/([^/]+))?$/.exec(path);
    if (candAvailMatch) {
      if (decoded.role !== "candidate") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const eventId = candAvailMatch[1];
      const slotIdParam = candAvailMatch[2];

      const isEnrolled = enrollments.some(
        (en) => en.eventId === eventId && en.candidateId === decoded.userId
      );
      const targetEvent = events.find((e) => e.id === eventId && e.isActive);
      if (!isEnrolled || !targetEvent) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      const candSlots = loadCollection(
        CANDIDATE_AVAILABILITY_STORAGE_KEY,
        createInitialCandidateAvailability
      );

      if (!slotIdParam && method === "GET") {
        const list = candSlots
          .filter(
            (s) => s.event_id === eventId && s.candidate_id === decoded.userId
          )
          .sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time))
          .map(toPublicSlot);
        return jsonResponse(200, { availability: list });
      }

      if (!slotIdParam && method === "POST") {
        const { startTime, endTime } = body || {};
        if (!isValidTimestamp(startTime) || !isValidTimestamp(endTime)) {
          return jsonResponse(400, {
            message:
              "startTime and endTime must be valid ISO 8601 timestamps with a timezone.",
          });
        }
        const startMs = Date.parse(startTime);
        const endMs = Date.parse(endTime);
        if (endMs <= startMs) {
          return jsonResponse(400, {
            message: "endTime must be later than startTime.",
          });
        }

        const overlaps = candSlots.some(
          (s) =>
            s.event_id === eventId &&
            s.candidate_id === decoded.userId &&
            Date.parse(s.start_time) < endMs &&
            Date.parse(s.end_time) > startMs
        );
        if (overlaps) {
          return jsonResponse(409, {
            message: "This availability overlaps an existing slot.",
          });
        }

        const newSlot = {
          id: candSlots.reduce((max, s) => Math.max(max, s.id), 0) + 1,
          event_id: eventId,
          candidate_id: decoded.userId,
          start_time: startTime,
          end_time: endTime,
          created_at: new Date().toISOString(),
        };
        candSlots.push(newSlot);
        saveCollection(CANDIDATE_AVAILABILITY_STORAGE_KEY, candSlots);
        return jsonResponse(201, {
          message: "Availability created successfully.",
          availability: toPublicSlot(newSlot),
        });
      }

      if (slotIdParam && method === "DELETE") {
        if (!/^[1-9]\d*$/.test(slotIdParam)) {
          return jsonResponse(400, {
            message: "Availability id must be a positive integer.",
          });
        }
        const slotId = Number(slotIdParam);
        const idx = candSlots.findIndex(
          (s) =>
            s.id === slotId &&
            s.event_id === eventId &&
            s.candidate_id === decoded.userId &&
            Date.parse(s.start_time) > Date.now()
        );
        if (idx === -1) {
          return jsonResponse(404, {
            message: "Future availability slot not found.",
          });
        }
        candSlots.splice(idx, 1);
        saveCollection(CANDIDATE_AVAILABILITY_STORAGE_KEY, candSlots);
        return jsonResponse(200, {
          message: "Availability deleted successfully.",
        });
      }
    }

    const slotsMatch = /^\/api\/events\/([^/]+)\/slots$/.exec(path);
    if (slotsMatch && method === "GET") {
      if (decoded.role !== "candidate") {
        return jsonResponse(403, {
          message: "You do not have permission to access this resource.",
        });
      }
      const eventId = slotsMatch[1];
      const isEnrolled = enrollments.some(
        (en) => en.eventId === eventId && en.candidateId === decoded.userId
      );
      const targetEvent = events.find((e) => e.id === eventId && e.isActive);
      if (!isEnrolled || !targetEvent) {
        return eventError(404, "EVENT_NOT_FOUND", "Event not found.");
      }

      const allSlots = loadCollection(
        EVENT_SLOTS_STORAGE_KEY,
        createInitialEventSlots
      );
      const bookings = loadCollection(
        BOOKINGS_STORAGE_KEY,
        createInitialBookings
      );
      const bookedIds = new Set(bookings.map((b) => String(b.availabilityId)));

      const freeSlots = allSlots
        .filter((s) => s.eventId === eventId && !bookedIds.has(s.availabilityId))
        .map(({ availabilityId, startTime, endTime }) => ({
          availabilityId,
          startTime,
          endTime,
        }));

      return jsonResponse(200, { slots: freeSlots });
    }
  }

  if (path.startsWith("/api/bookings")) {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    if (decoded.role !== "candidate") {
      return jsonResponse(403, {
        message: "You do not have permission to access this resource.",
      });
    }

    const allSlots = loadCollection(
      EVENT_SLOTS_STORAGE_KEY,
      createInitialEventSlots
    );
    const holds = loadCollection(HOLDS_STORAGE_KEY, () => []);
    const bookings = loadCollection(
      BOOKINGS_STORAGE_KEY,
      createInitialBookings
    );

    if (path === "/api/bookings/me" && method === "GET") {
      const own = bookings
        .filter((b) => b.candidateId === decoded.userId)
        .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))
        .map(({ id, availabilityId, startTime, endTime }) => ({
          id,
          availabilityId,
          startTime,
          endTime,
        }));
      return jsonResponse(200, { bookings: own });
    }

    if (path === "/api/bookings/holds" && method === "POST") {
      const availabilityId = body?.availabilityId;
      if (
        typeof availabilityId !== "string" ||
        !/^[1-9]\d*$/.test(availabilityId)
      ) {
        return jsonResponse(400, {
          message: "Provide a valid availabilityId.",
        });
      }

      const slot = allSlots.find((s) => s.availabilityId === availabilityId);
      if (!slot) {
        return jsonResponse(404, {
          message: "Availability slot not found.",
        });
      }

      if (Date.parse(slot.startTime) <= Date.now()) {
        return jsonResponse(409, {
          message: "Past availability slots cannot be held.",
        });
      }

      if (bookings.some((b) => String(b.availabilityId) === availabilityId)) {
        return jsonResponse(409, {
          message: "This availability slot is already booked.",
        });
      }

      if (slot.takenByOther) {
        return jsonResponse(409, {
          message: "This availability slot is held by another candidate.",
        });
      }

      const nowMs = Date.now();
      const activeHolds = holds.filter((h) => Date.parse(h.expiresAt) > nowMs);
      const existing = activeHolds.find(
        (h) => h.availabilityId === availabilityId
      );

      if (existing) {
        if (existing.candidateId !== decoded.userId) {
          return jsonResponse(409, {
            message: "This availability slot is held by another candidate.",
          });
        }
        saveCollection(HOLDS_STORAGE_KEY, activeHolds);
        return jsonResponse(200, {
          message: "Availability slot is already held by you.",
          hold: {
            availabilityId,
            expiresAt: existing.expiresAt,
          },
        });
      }

      const shortHold =
        sessionStorage.getItem("trialkeeper_mock_short_hold") === "true";
      const durationMs = shortHold ? 10 * 1000 : 5 * 60 * 1000;
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + durationMs).toISOString();

      activeHolds.push({
        availabilityId,
        candidateId: decoded.userId,
        expiresAt,
        createdAt,
      });
      saveCollection(HOLDS_STORAGE_KEY, activeHolds);

      return jsonResponse(201, {
        message: "Availability slot held for five minutes.",
        hold: {
          availability_id: availabilityId,
          candidate_id: decoded.userId,
          expires_at: expiresAt,
          created_at: createdAt,
        },
      });
    }

    if (path === "/api/bookings/confirm" && method === "POST") {
      const availabilityId = body?.availabilityId;
      if (
        typeof availabilityId !== "string" ||
        !/^[1-9]\d*$/.test(availabilityId)
      ) {
        return jsonResponse(400, {
          message: "Provide a valid availabilityId.",
        });
      }

      const slot = allSlots.find((s) => s.availabilityId === availabilityId);
      if (!slot) {
        return jsonResponse(404, {
          message: "Availability slot not found.",
        });
      }

      if (Date.parse(slot.startTime) <= Date.now()) {
        return jsonResponse(409, {
          message: "Past availability slots cannot be booked.",
        });
      }

      if (bookings.some((b) => String(b.availabilityId) === availabilityId)) {
        return jsonResponse(409, {
          message: "This availability slot is already booked.",
        });
      }

      if (slot.takenByOther) {
        return jsonResponse(409, {
          message: "This availability slot is held by another candidate.",
        });
      }

      const holdIdx = holds.findIndex((h) => h.availabilityId === availabilityId);
      if (holdIdx === -1) {
        return jsonResponse(409, {
          message: "No active hold exists for this availability slot.",
        });
      }

      const hold = holds[holdIdx];
      if (Date.parse(hold.expiresAt) <= Date.now()) {
        holds.splice(holdIdx, 1);
        saveCollection(HOLDS_STORAGE_KEY, holds);
        return jsonResponse(410, {
          message: "The availability hold has expired.",
        });
      }

      if (hold.candidateId !== decoded.userId) {
        return jsonResponse(409, {
          message: "This availability slot is held by another candidate.",
        });
      }

      const nextId = String(
        bookings.reduce((max, b) => Math.max(max, Number(b.id)), 0) + 1
      );
      const createdAt = new Date().toISOString();
      const newBooking = {
        id: nextId,
        availabilityId,
        candidateId: decoded.userId,
        startTime: slot.startTime,
        endTime: slot.endTime,
        createdAt,
      };
      bookings.push(newBooking);
      holds.splice(holdIdx, 1);
      saveCollection(BOOKINGS_STORAGE_KEY, bookings);
      saveCollection(HOLDS_STORAGE_KEY, holds);

      return jsonResponse(201, {
        message: "Interview booking confirmed.",
        booking: {
          id: newBooking.id,
          availability_id: availabilityId,
          candidate_id: decoded.userId,
          created_at: createdAt,
        },
      });
    }
  }

  if (path === "/api/schedules/generate" && method === "POST") {
    const authHeader = headers.Authorization || headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return jsonResponse(401, {
        message: "Access denied. Please provide a valid token.",
      });
    }

    const decoded = parseMockToken(authHeader);
    if (!decoded) {
      return jsonResponse(401, {
        message: "Invalid or expired token.",
      });
    }

    if (decoded.role !== "coordinator") {
      return jsonResponse(403, {
        message: "You do not have permission to access this resource.",
      });
    }

    const eventId = body?.eventId ? String(body.eventId) : "";
    if (!/^[1-9]\d{0,18}$/.test(eventId)) {
      return jsonResponse(400, {
        status: "error",
        message: "Request body must contain only a valid eventId.",
        schedule: [],
        unscheduled: [],
        errors: [
          {
            code: "INVALID_REQUEST",
            message: "Request body must contain only a valid eventId.",
            path: "eventId",
          },
        ],
      });
    }

    const events = loadCollection(EVENTS_STORAGE_KEY, createInitialEvents);
    const event = events.find(
      (e) => e.id === eventId && e.coordinatorId === decoded.userId && e.isActive
    );
    if (!event) {
      return jsonResponse(404, {
        status: "error",
        message: "Event not found.",
        schedule: [],
        unscheduled: [],
        errors: [
          {
            code: "EVENT_NOT_FOUND",
            message: "Event not found.",
            path: "eventId",
          },
        ],
      });
    }

    const scenario =
      sessionStorage.getItem("trialkeeper_mock_schedule_scenario") || "success";

    if (scenario === "timeout") {
      await delay(600);
      return jsonResponse(504, {
        status: "error",
        message: "The scheduling solver timed out.",
        schedule: [],
        unscheduled: [],
        errors: [
          {
            code: "SOLVER_TIMEOUT",
            message: "The scheduling solver timed out.",
          },
        ],
      });
    }

    const workingHours = loadCollection(
      WORKING_HOURS_STORAGE_KEY,
      createInitialWorkingHours
    ).filter((w) => w.eventId === eventId);
    const rounds = loadCollection(ROUNDS_STORAGE_KEY, createInitialRounds)
      .filter((r) => r.eventId === eventId)
      .sort((a, b) => a.order - b.order);
    const enrollments = loadCollection(
      ENROLLMENTS_STORAGE_KEY,
      createInitialEnrollments
    ).filter((en) => en.eventId === eventId);

    if (
      scenario === "missing_data" ||
      workingHours.length === 0 ||
      rounds.length === 0 ||
      enrollments.length === 0
    ) {
      const firstCandId = enrollments[0]?.candidateId ?? 1;
      const msg =
        enrollments.length === 0
          ? "At least one candidate must be enrolled to generate a schedule."
          : `Enrolled candidate ${firstCandId} has no available time.`;
      return jsonResponse(409, {
        status: "error",
        message: msg,
        schedule: [],
        unscheduled: [],
        errors: [
          {
            code: "MISSING_SCHEDULING_DATA",
            message: msg,
            path:
              enrollments.length === 0
                ? "candidates"
                : `candidates.${firstCandId}`,
          },
        ],
      });
    }

    const baseDate = event.startDate;
    const makeTimestamp = (dayOffset, hour, minute) => {
      const d = new Date(`${baseDate}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + dayOffset);
      d.setUTCHours(hour, minute, 0, 0);
      return d.toISOString();
    };

    const allPairs = [];
    enrollments.forEach((en, candIdx) => {
      rounds.forEach((round, roundIdx) => {
        const startHour = 4 + roundIdx * 2;
        const startMin = candIdx * 15;
        const startIso = makeTimestamp(
          roundIdx > 1 && event.endDate > event.startDate ? 1 : 0,
          startHour,
          startMin
        );
        const endIso = new Date(
          Date.parse(startIso) + round.durationMinutes * 60000
        ).toISOString();
        allPairs.push({
          candidateId: String(en.candidateId),
          roundId: round.roundId,
          interviewerId: "2",
          startTime: startIso,
          endTime: endIso,
        });
      });
    });

    if (scenario === "unschedulable") {
      return jsonResponse(200, {
        status: "unschedulable",
        message: "No interviews could be scheduled with the current availability.",
        schedule: [],
        unscheduled: allPairs.map((item) => ({
          candidateId: item.candidateId,
          roundId: item.roundId,
          reasonCode: "NO_INTERVIEWER_CAPACITY",
          message:
            "No interviewer with the required skills is available during working hours.",
        })),
        errors: [],
      });
    }

    if (scenario === "partial") {
      const scheduled = allPairs.slice(0, Math.max(1, allPairs.length - 1));
      const leftover =
        allPairs.length > 1
          ? allPairs.slice(allPairs.length - 1)
          : [
              {
                candidateId: String(enrollments[0].candidateId),
                roundId: rounds[0].roundId,
              },
            ];

      return jsonResponse(200, {
        status: "partial",
        message:
          "Generated a partial schedule; some interviews could not be scheduled.",
        schedule: allPairs.length > 1 ? scheduled : [],
        unscheduled: leftover.map((item) => ({
          candidateId: item.candidateId,
          roundId: item.roundId,
          reasonCode: "NO_MATCHING_SLOT",
          message:
            "No overlapping candidate and interviewer availability was found.",
        })),
        errors: [],
      });
    }

    return jsonResponse(200, {
      status: "success",
      message: "Schedule generated successfully.",
      schedule: allPairs,
      unscheduled: [],
      errors: [],
    });
  }

  return jsonResponse(404, { message: "Endpoint not found." });
}
