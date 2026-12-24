import { AppShell } from "../components/AppShell";

const NAV_ITEMS = [
  { to: "/coordinator", label: "Home", end: true },
  { to: "/coordinator/events", label: "Events" },
  { to: "/coordinator/rooms", label: "Rooms" },
  { to: "/coordinator/profile", label: "Profile" },
];

export function CoordinatorLayout() {
  return <AppShell roleLabel="Coordinator" navItems={NAV_ITEMS} />;
}
