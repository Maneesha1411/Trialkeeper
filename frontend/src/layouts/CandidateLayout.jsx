import { AppShell } from "../components/AppShell";

const NAV_ITEMS = [
  { to: "/candidate", label: "Home", end: true },
  { to: "/candidate/events", label: "My events" },
  { to: "/candidate/interviews", label: "My interviews" },
  { to: "/candidate/profile", label: "Profile" },
];

export function CandidateLayout() {
  return <AppShell roleLabel="Candidate" navItems={NAV_ITEMS} />;
}
