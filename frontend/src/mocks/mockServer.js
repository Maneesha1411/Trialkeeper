import { createInitialAvailability, DEMO_USERS } from "./mockData";

const STORAGE_KEY = "trialkeeper_mock_users";
const AVAILABILITY_STORAGE_KEY = "trialkeeper_mock_availability";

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

  const method = (options.method || "GET").toUpperCase();
  const headers = options.headers || {};
  const body = options.body ? JSON.parse(options.body) : undefined;
  const users = loadUsers();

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

  return jsonResponse(404, { message: "Endpoint not found." });
}
