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
  {
    id: 4,
    name: "Priya Sharma",
    email: "priya.sharma@example.com",
    password: "password123",
    role: "candidate",
    skill_tags: ["React", "TypeScript"],
    created_at: "2026-01-11T10:00:00.000Z",
  },
  {
    id: 5,
    name: "Samira Khan",
    email: "samira.khan@example.com",
    password: "password123",
    role: "candidate",
    skill_tags: ["Node.js", "PostgreSQL"],
    created_at: "2026-01-11T10:15:00.000Z",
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

export function createInitialEvents() {
  return [
    {
      id: "1",
      coordinatorId: 3,
      name: "Winter Engineering Hiring Drive",
      timeZone: "Asia/Kolkata",
      startDate: "2027-01-11",
      endDate: "2027-01-15",
      candidateBufferMinutes: 15,
      interviewerBufferMinutes: 10,
      isActive: true,
      createdAt: "2026-12-20T09:00:00.000Z",
    },
    {
      id: "2",
      coordinatorId: 3,
      name: "Frontend Specialist Cohort",
      timeZone: "Asia/Kolkata",
      startDate: "2027-02-01",
      endDate: "2027-02-03",
      candidateBufferMinutes: 10,
      interviewerBufferMinutes: 10,
      isActive: false,
      createdAt: "2026-12-21T11:30:00.000Z",
    },
  ];
}

export function createInitialWorkingHours() {
  return [
    {
      id: "1",
      eventId: "1",
      dayOfWeek: "MONDAY",
      startTime: "09:00:00",
      endTime: "17:00:00",
    },
    {
      id: "2",
      eventId: "1",
      dayOfWeek: "TUESDAY",
      startTime: "09:00:00",
      endTime: "17:00:00",
    },
  ];
}

export function createInitialRounds() {
  return [
    {
      eventId: "1",
      roundId: "Technical Screen",
      order: 1,
      durationMinutes: 45,
      requiredSkills: ["JavaScript", "React"],
    },
    {
      eventId: "1",
      roundId: "System Design",
      order: 2,
      durationMinutes: 60,
      requiredSkills: ["System Design", "SQL"],
    },
  ];
}

export function createInitialEnrollments() {
  return [
    {
      eventId: "1",
      candidateId: 1,
      enrolledAt: "2026-12-22T08:15:00.000Z",
    },
  ];
}

export function createInitialCandidateAvailability() {
  return [
    {
      id: 1,
      event_id: "1",
      candidate_id: 1,
      start_time: "2027-01-11T04:30:00.000Z",
      end_time: "2027-01-11T07:30:00.000Z",
      created_at: "2026-12-22T09:00:00.000Z",
    },
  ];
}

export function createInitialEventSlots() {
  return [
    {
      availabilityId: "101",
      interviewerId: 2,
      eventId: "1",
      startTime: "2027-01-11T04:00:00.000Z",
      endTime: "2027-01-11T07:00:00.000Z",
      takenByOther: false,
    },
    {
      availabilityId: "102",
      interviewerId: 6,
      eventId: "1",
      startTime: "2027-01-11T04:00:00.000Z",
      endTime: "2027-01-11T05:30:00.000Z",
      takenByOther: false,
    },
    {
      availabilityId: "103",
      interviewerId: 2,
      eventId: "1",
      startTime: "2027-01-12T05:00:00.000Z",
      endTime: "2027-01-12T07:00:00.000Z",
      takenByOther: false,
    },
    {
      availabilityId: "104",
      interviewerId: 2,
      eventId: "1",
      startTime: "2027-01-12T08:00:00.000Z",
      endTime: "2027-01-12T09:00:00.000Z",
      takenByOther: true,
    },
  ];
}

export function createInitialBookings() {
  return [
    {
      id: "1",
      availabilityId: "100",
      candidateId: 1,
      interviewerId: 2,
      eventId: "1",
      roundId: "System Design",
      roomName: "Room A - Cedar",
      startTime: "2027-01-14T05:30:00.000Z",
      endTime: "2027-01-14T06:30:00.000Z",
      status: "confirmed",
      cancelledAt: null,
      createdAt: "2026-12-22T10:00:00.000Z",
    },
  ];
}

export function createInitialRooms() {
  return [
    {
      id: "1",
      name: "Room A - Cedar",
      location: "Floor 3, East Wing",
      capacity: 4,
    },
    {
      id: "2",
      name: "Room B - Maple",
      location: "Floor 3, West Wing",
      capacity: 2,
    },
  ];
}

export function createInitialNotifications() {
  return [
    {
      id: "1",
      userId: 1,
      type: "booking_confirmed",
      title: "Interview confirmed",
      message: "Your System Design interview is confirmed in Room A - Cedar.",
      eventId: "1",
      isRead: false,
      createdAt: "2026-12-24T08:00:00.000Z",
    },
    {
      id: "2",
      userId: 1,
      type: "event_enrolled",
      title: "Enrolled in event",
      message: "You have been enrolled in Winter Engineering Hiring Drive.",
      eventId: "1",
      isRead: true,
      createdAt: "2026-12-23T09:00:00.000Z",
    },
    {
      id: "3",
      userId: 2,
      type: "booking_confirmed",
      title: "New interview booked",
      message: "Alex Rivera booked System Design in Room A - Cedar.",
      eventId: "1",
      isRead: false,
      createdAt: "2026-12-24T08:00:00.000Z",
    },
    {
      id: "4",
      userId: 3,
      type: "booking_confirmed",
      title: "New candidate booking",
      message: "Alex Rivera booked System Design for Winter Engineering Hiring Drive.",
      eventId: "1",
      isRead: false,
      createdAt: "2026-12-24T08:00:00.000Z",
    },
  ];
}
