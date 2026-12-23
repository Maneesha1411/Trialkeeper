import { useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { USE_MOCKS } from "../api/client";
import { useAuth } from "../context/AuthContext";

export function AppShell({ roleLabel, navItems }) {
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="shell">
      <header className="shell-header">
        <div className="shell-header-inner">
          <div className="shell-brand-group">
            <span className="shell-brand">TrialKeeper</span>
            <span className="shell-role-badge">{roleLabel}</span>
            {USE_MOCKS && <span className="demo-badge">Demo mode</span>}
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
