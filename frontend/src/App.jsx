import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { ProtectedRoute } from "./components/ProtectedRoute";
import {
  LoadingState,
  SessionErrorScreen,
  SessionLoadingScreen,
} from "./components/StatusViews";
import {
  AuthProvider,
  getHomePathForRole,
  useAuth,
} from "./context/AuthContext";
import { CandidateLayout } from "./layouts/CandidateLayout";
import { CoordinatorLayout } from "./layouts/CoordinatorLayout";
import { InterviewerLayout } from "./layouts/InterviewerLayout";
import { CandidateEventsPage } from "./pages/CandidateEventsPage";
import { CandidateHomePage } from "./pages/CandidateHomePage";
import { CandidateInterviewsPage } from "./pages/CandidateInterviewsPage";
import { CoordinatorHomePage } from "./pages/CoordinatorHomePage";
import { EventDetailPage } from "./pages/EventDetailPage";
import { EventsPage } from "./pages/EventsPage";
import { InterviewerHomePage } from "./pages/InterviewerHomePage";
import { InterviewerInterviewsPage } from "./pages/InterviewerInterviewsPage";
import { LoginPage } from "./pages/LoginPage";
import { ProfilePage } from "./pages/ProfilePage";
import { RegisterPage } from "./pages/RegisterPage";
import { RoomsPage } from "./pages/RoomsPage";

const AvailabilityPage = lazy(() => import("./pages/AvailabilityPage"));
const CandidateEventDetailPage = lazy(
  () => import("./pages/CandidateEventDetailPage")
);

function RootRedirect() {
  const {
    isAuthenticated,
    isCheckingSession,
    sessionError,
    verifySession,
    logout,
    user,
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

  if (isAuthenticated && user) {
    return <Navigate to={getHomePathForRole(user.role)} replace />;
  }

  return <Navigate to="/login" replace />;
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<RootRedirect />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />

          <Route element={<ProtectedRoute allowedRoles={["candidate"]} />}>
            <Route path="/candidate" element={<CandidateLayout />}>
              <Route index element={<CandidateHomePage />} />
              <Route path="events" element={<CandidateEventsPage />} />
              <Route
                path="events/:id"
                element={
                  <Suspense
                    fallback={<LoadingState message="Loading calendar..." />}
                  >
                    <CandidateEventDetailPage />
                  </Suspense>
                }
              />
              <Route path="interviews" element={<CandidateInterviewsPage />} />
              <Route path="profile" element={<ProfilePage />} />
            </Route>
          </Route>

          <Route element={<ProtectedRoute allowedRoles={["interviewer"]} />}>
            <Route path="/interviewer" element={<InterviewerLayout />}>
              <Route index element={<InterviewerHomePage />} />
              <Route
                path="availability"
                element={
                  <Suspense
                    fallback={<LoadingState message="Loading calendar..." />}
                  >
                    <AvailabilityPage />
                  </Suspense>
                }
              />
              <Route path="interviews" element={<InterviewerInterviewsPage />} />
              <Route path="profile" element={<ProfilePage />} />
            </Route>
          </Route>

          <Route element={<ProtectedRoute allowedRoles={["coordinator"]} />}>
            <Route path="/coordinator" element={<CoordinatorLayout />}>
              <Route index element={<CoordinatorHomePage />} />
              <Route path="events" element={<EventsPage />} />
              <Route path="events/:id" element={<EventDetailPage />} />
              <Route path="rooms" element={<RoomsPage />} />
              <Route path="profile" element={<ProfilePage />} />
            </Route>
          </Route>

          <Route path="*" element={<RootRedirect />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
