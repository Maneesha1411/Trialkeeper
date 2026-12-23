import { DEMO_USERS } from "./mockData";

const STORAGE_KEY = "trialkeeper_mock_users";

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

  return jsonResponse(404, { message: "Endpoint not found." });
}
