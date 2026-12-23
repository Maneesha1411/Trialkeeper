import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { api, configureApiAuth } from "../api/client";

const TOKEN_KEY = "trialkeeper_token";
const USER_KEY = "trialkeeper_user";

const AuthContext = createContext(null);

function readStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function getHomePathForRole(role) {
  if (role === "candidate") return "/candidate";
  if (role === "interviewer") return "/interviewer";
  if (role === "coordinator") return "/coordinator";
  return "/login";
}

export function AuthProvider({ children }) {
  const navigate = useNavigate();
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState(() => readStoredUser());
  const [isCheckingSession, setIsCheckingSession] = useState(() =>
    Boolean(localStorage.getItem(TOKEN_KEY))
  );
  const [sessionError, setSessionError] = useState(null);
  const [sessionNotice, setSessionNotice] = useState(null);

  const clearSession = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    try {
      const keysToRemove = [];
      for (let i = 0; i < sessionStorage.length; i += 1) {
        const key = sessionStorage.key(i);
        if (key && key.startsWith("trialkeeper_hold_")) {
          keysToRemove.push(key);
        }
      }
      keysToRemove.forEach((key) => sessionStorage.removeItem(key));
    } catch {
      // Ignore storage errors.
    }
    setToken(null);
    setUser(null);
    setSessionError(null);
  }, []);

  const handleUnauthorized = useCallback(() => {
    clearSession();
    setSessionNotice("Your session expired, please log in again.");
    navigate("/login", { replace: true });
  }, [clearSession, navigate]);

  useEffect(() => {
    configureApiAuth({
      getToken: () => localStorage.getItem(TOKEN_KEY),
      onUnauthorized: handleUnauthorized,
    });
  }, [handleUnauthorized]);

  const verifySession = useCallback(async () => {
    const savedToken = localStorage.getItem(TOKEN_KEY);
    if (!savedToken) {
      setIsCheckingSession(false);
      return;
    }

    setIsCheckingSession(true);
    setSessionError(null);

    try {
      const data = await api.getProfile();
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      setUser(data.user);
    } catch (err) {
      if (err.isNetworkError) {
        setSessionError(err.message);
      } else if (err.status !== 401) {
        setSessionError(err.message || "Could not verify your session.");
      }
    } finally {
      setIsCheckingSession(false);
    }
  }, []);

  useEffect(() => {
    verifySession();
  }, [verifySession]);

  const login = useCallback(
    async ({ email, password }) => {
      setSessionNotice(null);
      const data = await api.login({ email, password });
      localStorage.setItem(TOKEN_KEY, data.token);
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      setToken(data.token);
      setUser(data.user);
      setSessionError(null);
      return data.user;
    },
    []
  );

  const register = useCallback(async ({ name, email, password, role }) => {
    return api.register({ name, email, password, role });
  }, []);

  const logout = useCallback(() => {
    clearSession();
    setSessionNotice(null);
    navigate("/login", { replace: true });
  }, [clearSession, navigate]);

  const updateUser = useCallback((nextUser) => {
    localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
    setUser(nextUser);
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        token,
        user,
        isAuthenticated: Boolean(token && user),
        isCheckingSession,
        sessionError,
        sessionNotice,
        verifySession,
        login,
        register,
        logout,
        updateUser,
        clearSessionNotice,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider.");
  }
  return ctx;
}
