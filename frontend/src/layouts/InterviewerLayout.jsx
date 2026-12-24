import { AppShell } from "../components/AppShell";

const NAV_ITEMS = [
  { to: "/interviewer", label: "Home", end: true },
  { to: "/interviewer/availability", label: "Availability" },
  { to: "/interviewer/interviews", label: "My interviews" },
  { to: "/interviewer/profile", label: "Profile" },
];

export function InterviewerLayout() {
  return <AppShell roleLabel="Interviewer" navItems={NAV_ITEMS} />;
}
