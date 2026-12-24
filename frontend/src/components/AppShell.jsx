import { useCallback, useEffect, useRef, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { api, USE_MOCKS } from "../api/client";
import { useAuth } from "../context/AuthContext";

export function AppShell({ roleLabel, navItems }) {
  const { user, isAuthenticated, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifError, setNotifError] = useState("");
  const [markingAll, setMarkingAll] = useState(false);
  const notifRef = useRef(null);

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

  // Close notification dropdown on outside click.
  useEffect(() => {
    if (!notifOpen) return;
    const handleClickOutside = (event) => {
      if (notifRef.current && !notifRef.current.contains(event.target)) {
        setNotifOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [notifOpen]);

  function handleToggleBell() {
    const nextOpen = !notifOpen;
    setNotifOpen(nextOpen);
    if (nextOpen) {
      fetchNotifications({ surfaceError: true });
    }
  }

  async function handleMarkRead(notif) {
    if (notif.isRead) return;
    try {
      await api.markNotificationRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch {
      // Ignore transient mark-read failure in dropdown.
    }
  }

  async function handleMarkAllRead() {
    if (markingAll || unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await api.markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch {
      // Ignore transient mark-all-read failure in dropdown.
    } finally {
      setMarkingAll(false);
    }
  }

  return (
    <div className="shell">
      <header className="shell-header">
        <div className="shell-header-inner">
          <div className="shell-brand-group">
            <span className="shell-brand">TrialKeeper</span>
            <span className="shell-role-badge">{roleLabel}</span>
            {USE_MOCKS && <span className="demo-badge">Demo mode</span>}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--space-2)",
            }}
          >
            <div className="notif-wrapper" ref={notifRef}>
              <button
                type="button"
                className="notif-bell-btn"
                aria-label="Notifications"
                aria-expanded={notifOpen}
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
                  <span className="notif-badge">{unreadCount}</span>
                )}
              </button>

              {notifOpen && (
                <div className="notif-dropdown" role="region" aria-label="Notifications">
                  <div className="notif-header">
                    <strong style={{ fontSize: "var(--font-size-sm)" }}>
                      Notifications
                    </strong>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{
                          padding: "var(--space-1) var(--space-2)",
                          fontSize: "var(--font-size-xs)",
                        }}
                        disabled={markingAll}
                        onClick={handleMarkAllRead}
                      >
                        {markingAll ? "Marking..." : "Mark all read"}
                      </button>
                    )}
                  </div>

                  {notifError ? (
                    <p
                      className="event-meta"
                      style={{ color: "var(--color-error)" }}
                    >
                      {notifError}
                    </p>
                  ) : notifications.length === 0 ? (
                    <p className="event-meta">No notifications yet.</p>
                  ) : (
                    <div className="notif-list">
                      {notifications.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          className={`notif-item${n.isRead ? "" : " unread"}`}
                          onClick={() => handleMarkRead(n)}
                        >
                          <span className="notif-item-title">{n.title}</span>
                          <span className="notif-item-msg">{n.message}</span>
                          <span className="notif-item-time">
                            {new Date(n.createdAt).toLocaleString()}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className="shell-menu-toggle"
              aria-expanded={menuOpen}
              aria-label="Toggle navigation"
              onClick={() => setMenuOpen((prev) => !prev)}
            >
              {menuOpen ? "Close" : "Menu"}
            </button>
          </div>

          <div className={`shell-nav-group${menuOpen ? " open" : ""}`}>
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
                <span className="shell-user-name">{user.name}</span>
              )}
              <button
                type="button"
                className="btn btn-secondary"
                onClick={logout}
              >
                Log out
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="shell-main">
        <Outlet />
      </main>
    </div>
  );
}
