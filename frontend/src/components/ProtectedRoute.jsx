import { Navigate, Outlet, useLocation } from "react-router-dom";
import { getHomePathForRole, useAuth } from "../context/AuthContext";
import { SessionErrorScreen, SessionLoadingScreen } from "./StatusViews";

export function ProtectedRoute({ allowedRoles }) {
  const location = useLocation();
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
    return <Navigate to="/login" replace state={{ from: location }} />;
  }

  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return <Navigate to={getHomePathForRole(user.role)} replace />;
  }

  return <Outlet />;
}
