import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { api, USE_MOCKS } from "../api/client";
import { useAuth } from "../context/AuthContext";
import { formatDisplayDateTime } from "../utils/dateFormat";
import { ThemeToggle } from "./ThemeToggle";

function getUserInitials(name) {
  if (!name || typeof name !== "string") return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function AppShell({ roleLabel, navItems }) {
  const { user, isAuthenticated, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifError, setNotifError] = useState("");
  const [markingAll, setMarkingAll] = useState(false);
  const notifRef = useRef(null);
  const notifDropdownRef = useRef(null);
  const bellButtonRef = useRef(null);
  const menuToggleRef = useRef(null);

  const fetchNotifications = useCallback(
    async ({ surfaceError = false } = {}) => {
      if (!isAuthenticated) return;
      try {
        const data = await api.getNotifications();
        setNotifications(data.notifications);
        setUnreadCount(data.unreadCount);
        if (surfaceError) {
          setNotifError("");
        }
      } catch (err) {
        if (surfaceError) {
          setNotifError(err.message || "Could not load notifications.");
        }
      }
    },
    [isAuthenticated]
  );

  // Poll every 30s only while logged in and the tab is visible.
  useEffect(() => {
    if (!isAuthenticated) return;

    let intervalId = null;

    const startPolling = () => {
      if (intervalId) clearInterval(intervalId);
      if (document.visibilityState === "visible") {
        fetchNotifications({ surfaceError: false });
        intervalId = setInterval(() => {
          if (document.visibilityState === "visible") {
            fetchNotifications({ surfaceError: false });
          }
        }, 30000);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        startPolling();
      } else if (intervalId) {
        clearInterval(intervalId);
        intervalId = null;
      }
    };

    startPolling();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      if (intervalId) clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isAuthenticated, fetchNotifications]);

  // Close notification dropdown on outside click or Escape, and focus dropdown on open.
  useEffect(() => {
    if (!notifOpen) return;
    const focusTimer = window.requestAnimationFrame(() => {
      notifDropdownRef.current?.focus();
    });
    const handleClickOutside = (event) => {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    };
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setNotifOpen(false);
        bellButtonRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusTimer);
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [notifOpen]);

  // Close mobile menu on Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        menuToggleRef.current?.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [menuOpen]);

  function handleToggleBell() {
    const nextOpen = !notifOpen;
    if (nextOpen) {
      setMenuOpen(false);
      fetchNotifications({ surfaceError: true });
    }
    setNotifOpen(nextOpen);
  }

  function handleToggleMenu() {
    const nextOpen = !menuOpen;
    if (nextOpen) {
      setNotifOpen(false);
    }
    setMenuOpen(nextOpen);
  }

  async function handleMarkRead(notif) {
    if (notif.isRead) return;
    setNotifError("");
    try {
      await api.markNotificationRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setNotifError(err.message || "Could not mark notification as read.");
    }
  }

  async function handleMarkAllRead() {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    setNotifError("");
    try {
      await api.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      setNotifError(err.message || "Could not mark all notifications as read.");
    } finally {
      setMarkingAll(false);
    }
  }

  return (
    <div className="shell">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="shell-header">
        <div className="shell-header-inner">
          <div className="shell-brand-group">
            <span className="shell-brand">TrialKeeper</span>
            <span className="shell-role-badge">{roleLabel}</span>
            {USE_MOCKS && <span className="demo-badge">Demo mode</span>}
          </div>

          <div
            className={`shell-nav-group${menuOpen ? " open" : ""}`}
            id="primary-navigation"
          >
            <nav className="shell-nav" aria-label={`${roleLabel} navigation`}>
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setMenuOpen(false)}
                  className={({ isActive }) =>
                    `shell-nav-link${isActive ? " active" : ""}`
                  }
                >
                  {item.label}
                </NavLink>
              ))}
            </nav>

            <div className="shell-user-actions">
              {user?.name && (
                <div className="shell-user-chip">
                  <span className="shell-user-avatar" aria-hidden="true">
                    {getUserInitials(user.name)}
                  </span>
                  <span className="shell-user-name">{user.name}</span>
                </div>
              )}
              <button
                type="button"
                className="btn btn-secondary shell-logout-btn"
                onClick={() => {
                  setMenuOpen(false);
                  logout();
                }}
              >
                Log out
              </button>
            </div>
          </div>

          <div className="shell-utility-controls">
            <ThemeToggle />
            <div className="notif-wrapper" ref={notifRef}>
              <button
                ref={bellButtonRef}
                type="button"
                className="notif-bell-btn"
                aria-label={
                  unreadCount > 0
                    ? `Notifications (${unreadCount} unread)`
                    : "Notifications"
                }
                aria-expanded={notifOpen}
                aria-haspopup="true"
                onClick={handleToggleBell}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                  <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                </svg>
                {unreadCount > 0 && (
                  <span className="notif-badge" aria-hidden="true">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div
                  ref={notifDropdownRef}
                  className="notif-dropdown"
                  role="region"
                  aria-label="Notifications"
                  tabIndex={-1}
                >
                  <div className="notif-header">
                    <strong className="notif-title">Notifications</strong>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary notif-mark-all-btn"
                        disabled={markingAll}
                        onClick={handleMarkAllRead}
                      >
                        {markingAll ? "Marking..." : "Mark all read"}
                      </button>
                    )}
                  </div>

                  {notifError && (
                    <p className="notif-error" role="alert">
                      {notifError}
                    </p>
                  )}

                  {!notifError && notifications.length === 0 ? (
                    <p className="notif-empty">No notifications yet.</p>
                  ) : notifications.length > 0 ? (
                    <div className="notif-list">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          className={`notif-item${n.isRead ? "" : " unread"}`}
                          onClick={() => handleMarkRead(n)}
                        >
                          <span className="notif-item-header">
                            <span className="notif-item-title">{n.title}</span>
                            {!n.isRead && (
                              <span
                                className="notif-unread-dot"
                                aria-label="Unread"
                              />
                            )}
                          </span>
                          <span className="notif-item-msg">{n.message}</span>
                          <span className="notif-item-time">
                            {formatDisplayDateTime(n.createdAt)}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </div>

            <button
              ref={menuToggleRef}
              type="button"
              className="shell-menu-toggle"
              aria-expanded={menuOpen}
              aria-controls="primary-navigation"
              aria-label={menuOpen ? "Close navigation" : "Open navigation"}
              onClick={handleToggleMenu}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {menuOpen ? (
                  <>
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </>
                ) : (
                  <>
                    <line x1="3" y1="6" x2="21" y2="6" />
                    <line x1="3" y1="12" x2="21" y2="12" />
                    <line x1="3" y1="18" x2="21" y2="18" />
                  </>
                )}
              </svg>
            </button>
          </div>
        </div>
      </header>

      {menuOpen && (
        <div
          className="shell-nav-backdrop"
          aria-hidden="true"
          onClick={() => setMenuOpen(false)}
        />
      )}

      <main id="main-content" className="shell-main" tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  );
}
