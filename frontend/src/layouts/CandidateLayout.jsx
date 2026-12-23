import { AppShell } from "../components/AppShell";

const NAV_ITEMS = [
  { to: "/candidate", label: "Home", end: true },
  { to: "/candidate/profile", label: "Profile" },
];

export function CandidateLayout() {
  return <AppShell roleLabel="Candidate" navItems={NAV_ITEMS} />;
}
