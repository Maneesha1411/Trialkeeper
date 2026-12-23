export const DEMO_USERS = [
  {
    id: 1,
    name: "Alex Rivera",
    email: "candidate@trialkeeper.dev",
    password: "password123",
    role: "candidate",
    skill_tags: ["JavaScript", "React", "SQL"],
    created_at: "2026-01-10T09:00:00.000Z",
  },
  {
    id: 2,
    name: "Jordan Lee",
    email: "interviewer@trialkeeper.dev",
    password: "password123",
    role: "interviewer",
    skill_tags: ["System Design", "Node.js", "PostgreSQL"],
    created_at: "2026-01-10T09:05:00.000Z",
  },
  {
    id: 3,
    name: "Morgan Patel",
    email: "coordinator@trialkeeper.dev",
    password: "password123",
    role: "coordinator",
    skill_tags: ["Scheduling", "Operations"],
    created_at: "2026-01-10T09:10:00.000Z",
  },
];

function futureSlotIso(daysFromNow, startHour, durationMinutes) {
  const start = new Date();
  start.setDate(start.getDate() + daysFromNow);
  start.setHours(startHour, 0, 0, 0);
  const end = new Date(start.getTime() + durationMinutes * 60 * 1000);
  return {
    start_time: start.toISOString(),
    end_time: end.toISOString(),
  };
}

export function createInitialAvailability() {
  const slot1 = futureSlotIso(1, 10, 60);
  const slot2 = futureSlotIso(1, 14, 90);
  const slot3 = futureSlotIso(2, 11, 60);

  return [
    {
      id: 1,
      interviewer_id: 2,
      ...slot1,
      created_at: new Date().toISOString(),
      hasBooking: false,
    },
    {
      id: 2,
      interviewer_id: 2,
      ...slot2,
      created_at: new Date().toISOString(),
      hasBooking: true,
    },
    {
      id: 3,
      interviewer_id: 2,
      ...slot3,
      created_at: new Date().toISOString(),
      hasBooking: false,
    },
  ];
}
