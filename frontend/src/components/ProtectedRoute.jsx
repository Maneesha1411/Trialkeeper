import { Navigate, Outlet } from "react-router-dom";
import { getHomePathForRole, useAuth } from "../context/AuthContext";
import { SessionErrorScreen, SessionLoadingScreen } from "./StatusViews";

export function ProtectedRoute({ allowedRoles }) {
  const {
    isAuthenticated,
    isCheckingSession,
    sessionError,
    verifySession,
    user,
    logout,
  } = useAuth();

  if (isCheckingSession) {
    return <SessionLoadingScreen />;
  }

  if (sessionError) {
    return (
      <SessionErrorScreen
        message={sessionError}
        onRetry={verifySession}
        onLogout={logout}
      />
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getHomePathForRole(user.role)} replace />;
  }

  return <Outlet />;
}
