# TrialKeeper

TrialKeeper is an interview scheduling web application for hiring events. It helps coordinators set up multi-round interview events, lets interviewers share their open availability, lets candidates submit availability or book interview slots directly, and uses a constraint solver to generate draft schedules.

---

## Features

### Candidates
- Register and log in, view candidate ID, and edit name and skill tags on **Profile**.
- View active enrolled events on **My events**.
- Add and delete available time slots per event on an interactive calendar (restricted to the event's dates in the event's timezone).
- **Book interview** directly: choose a round, browse back-to-back free slots within the event's working hours (filtered by required interviewer skills), place a 5-minute hold, release a hold, or confirm a booking.
- View confirmed and cancelled bookings on **My interviews**, cancel future interviews, rebook cancelled rounds, and download `.ics` calendar files (with room location when assigned).
- Receive and manage in-app notifications from the header bell.

### Interviewers
- Register and log in, and edit name and skill tags on **Profile**.
- Manage open availability windows on a FullCalendar view (**Availability**): drag or use the form to add future slots, and click future slots to delete them.
- View booked interviews on **My interviews**, download `.ics` files, and cancel future interviews.
- Receive and manage in-app notifications from the header bell.

### Coordinators
- Bootstrap the initial coordinator account via CLI (`backend/scripts/bootstrapCoordinator.js`).
- Create and manage interview events (**Events**): name, IANA timezone, start/end dates, buffer minutes, and active/inactive status.
- Configure event **Working hours** (weekday + local `HH:MM` windows), **Rounds** (order, duration, required skills), and **Candidates** (search by name or email and enrol/remove).
- Manage shared interview **Rooms** (name, location, capacity).
- View and cancel event bookings on the **Bookings** tab, and copy a candidate booking link.
- Generate and save versioned draft schedules on the **Schedule** tab using the Python OR-Tools solver.
- Review event schedule history (`draft`, `published`, `discarded`, and `superseded` versions), inspect saved schedules, and discard drafts.
- Manually change the assigned room for a draft interview from available rooms at that time.
- Publish a draft schedule to atomically create confirmed bookings and notify the involved candidates and interviewers.
- Receive and manage in-app notifications from the header bell.

---

## Architecture

```mermaid
flowchart LR
  User["Browser (React + Vite)"] -->|"HTTPS / JSON + JWT"| API["Backend API (Express 5 / Node.js)"]
  API -->|"SQL (pg + btree_gist)"| DB[("PostgreSQL")]
  API -->|"POST /api/schedules/generate (30s timeout)"| Solver["Scheduling Solver (FastAPI + OR-Tools CP-SAT)"]
```

- **Frontend (`frontend/`)**: React + Vite + React Router + FullCalendar. Includes a `VITE_USE_MOCKS=true` demo mode for running without the backend.
- **Backend (`backend/`)**: Express 5 REST API with JWT authentication, role-based access control, PostgreSQL transactions, and advisory/row locking.
- **Solver Service (`backend/solver-service/`)**: FastAPI microservice using Google OR-Tools CP-SAT (`ortools`).
- **Database**: PostgreSQL with the `btree_gist` extension for time-range exclusion constraints.

---

## Scheduling Algorithm (`backend/solver-service/app/services/scheduling_solver.py`)

When a coordinator generates a schedule, the backend loads event details, working hours, rounds, enrolled candidates, qualified interviewers, rooms, and existing bookings/holds, then sends them to the solver:

- **Candidate start times**: Generated in 5-minute increments (`START_INCREMENT_MINUTES = 5`) inside the event's working hours in the event timezone, clipped to candidate availability, interviewer availability, and breaks.
- **Variables per `(candidate, round)` pair**:
  - `scheduled`: a boolean variable indicating whether the interview is scheduled.
  - `start`: one integer start-time variable (in minutes from the earliest valid start) over the valid start times for that pair.
  - **Interviewer optional intervals**: For each qualified interviewer, a boolean `interviewer` variable and a `NewOptionalFixedSizeIntervalVar` of length `duration + interviewer_buffer`, linked to `start` and constrained so `sum(interviewer_options) == scheduled`.
  - **Room optional intervals** (when rooms are configured): For each room with free time, a boolean `room` variable and a `NewOptionalFixedSizeIntervalVar` of length `duration`, linked to `start` and constrained so `sum(room_options) == scheduled`.
- **Constraints**:
  - **NoOverlap**: `model.AddNoOverlap` on each interviewer's optional intervals (enforcing no overlap plus `bufferMinutes.interviewer`) and on each room's optional intervals (enforcing no two interviews in the same room at once).
  - **Round order & candidate buffer**: For any two rounds of the same candidate, when both are scheduled, the later round must start at or after `earlier.start + earlier.duration + bufferMinutes.candidate`.
- **Objective**: `model.Maximize(sum(pair["scheduled"]))` — schedule as many interviews as possible.
- **Greedy starting schedule**: `_greedy_schedule` places interviews one by one at the earliest free time and passes that solution to CP-SAT via `model.AddHint` on `scheduled`, `start`, `interviewer`, and `room`.
- **Time limit & workers**: Runs with `num_search_workers = 8` and `DEFAULT_TIME_LIMIT_SECONDS = 15.0` (15-second default time limit, below the Node backend's 30-second `SOLVER_TIMEOUT_MS = 30000`). If time runs out, CP-SAT returns the best feasible schedule found so far.

### Complexity Analysis

Let:
- $C$ = number of candidates
- $R$ = number of rounds
- $I$ = number of interviewers
- $M$ = number of rooms (or $0$ if no rooms are configured)
- $T$ = number of valid 5-minute start times in the event's working hours

In this model:
- Each `(candidate, round)` pair creates $1$ `scheduled` boolean and $1$ `start` integer variable (domain size up to $T$), giving at most $2 \cdot C \cdot R$ pair variables.
- Each pair creates up to $I$ interviewer booleans + optional intervals and up to $M$ room booleans + optional intervals, giving $O(C \cdot R \cdot (I + M))$ boolean variables and optional intervals in total.
- Candidate round-order constraints add $O(C \cdot R^2)$ constraints, and resource conflicts are handled by $I + M$ `NoOverlap` constraints.

Even with this compact representation, multi-resource scheduling with buffers, round ordering, skill matching, and `NoOverlap` across interviewers and rooms is NP-hard in the worst case: the search tree over start times and resource assignments can grow exponentially with $C$, $R$, $I$, $M$, and $T$. The `_greedy_schedule` hint and 15-second time limit ensure the solver still returns a usable schedule on overcrowded events.

---

## How Double Booking Is Prevented

TrialKeeper combines three layers in PostgreSQL inside `backend/src/controllers/bookingController.js`:

1. **Short-lived holds (`availability_holds`)**: Selecting a slot creates a 5-minute hold (`expires_at <= created_at + INTERVAL '5 minutes'`). Expired holds overlapping the target resource are purged before checking conflicts.
2. **Deterministic advisory & row locks**: Every hold and confirm transaction acquires PostgreSQL transaction-scoped advisory locks (`pg_advisory_xact_lock`) in a fixed global order—`candidate` (`1414677314`) then `interviewer` (`1414677315`)—followed by `FOR UPDATE` row locks on `interviewer_availability` and `rooms`. Overlapping active holds are prevented by these locks plus overlap checks inside the same transaction (an expiry check using the current time cannot be part of a database constraint).
3. **Database GiST exclusion constraints (`btree_gist`)**: Even if two requests race, PostgreSQL enforces non-overlapping half-open `[start_time, end_time)` ranges for **confirmed bookings** (`WHERE status = 'confirmed'`):
   - Interviewer (`interview_bookings_no_interviewer_overlap`)
   - Candidate (`interview_bookings_no_candidate_overlap`)
   - Room (`interview_bookings_no_room_overlap`)

---

## Database Tables & Migration Order

Apply the SQL files in `backend/` in order (`000` through `007`):

1. **`000_create_users.sql`**: `users` (id, name, email, password_hash, role, skill_tags, created_at) with case-insensitive unique email index.
2. **`001_user_profiles_and_interviewer_availability.sql`**: Enables `btree_gist`, ensures `skill_tags` on `users`, creates `interviewer_availability` with non-overlapping GiST constraint.
3. **`002_interview_bookings_and_holds.sql`**: Creates `availability_holds` (5-minute expiry constraint) and `interview_bookings`.
4. **`003_event_scheduling.sql`**: Creates `events` (with IANA timezone trigger), `event_working_hours`, `event_rounds`, `event_candidates`, and `event_candidate_availability`.
5. **`004_interval_bookings_and_event_links.sql`**: Upgrades `availability_holds` and `interview_bookings` to sub-interval `[start_time, end_time)` bookings with `event_id`, `round_id`, `status`, `cancelled_at`, `cancelled_by`, and GiST exclusion constraints.
6. **`005_rooms.sql`**: Creates `rooms` (case-insensitive unique name), adds `room_id` to `availability_holds` and `interview_bookings`, and adds `interview_bookings_no_room_overlap`.
7. **`006_notifications.sql`**: Creates `notifications` (per-user type, title, message, event_id, is_read, created_at).
8. **`007_schedule_drafts_and_publishing.sql`**: Creates `schedules` (versioned per event with `draft`, `published`, `discarded`, and `superseded` statuses), `schedule_assignments` (with per-schedule GiST non-overlap constraints for interviewer, candidate, and room), and `schedule_unscheduled`; adds `source_schedule_id` to `interview_bookings`; and adds triggers enforcing draft-only edits/deletes and immutable published metadata.

---

## Windows Setup

The backend, solver, and frontend each need their own PowerShell terminal, opened in the main project folder.

### 1. Database (PostgreSQL)
1. Install PostgreSQL (with `btree_gist` available, included in standard PostgreSQL installations).
2. Create a database (for example `trialkeeper`) and run migrations `000` through `007` in order using `psql`:
   ```powershell
   psql -U postgres -d trialkeeper -f backend/000_create_users.sql
   psql -U postgres -d trialkeeper -f backend/001_user_profiles_and_interviewer_availability.sql
   psql -U postgres -d trialkeeper -f backend/002_interview_bookings_and_holds.sql
   psql -U postgres -d trialkeeper -f backend/003_event_scheduling.sql
   psql -U postgres -d trialkeeper -f backend/004_interval_bookings_and_event_links.sql
   psql -U postgres -d trialkeeper -f backend/005_rooms.sql
   psql -U postgres -d trialkeeper -f backend/006_notifications.sql
   psql -U postgres -d trialkeeper -f backend/007_schedule_drafts_and_publishing.sql
   ```

### 2. Backend (`backend/`)
1. Copy `backend/.env.example` to `backend/.env` and set your values:
   - Server & CORS: `PORT`, `NODE_ENV`, `ALLOWED_ORIGINS`
   - Auth: `JWT_SECRET`
   - Database: `DATABASE_URL` or `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL`, `DB_SSL_REJECT_UNAUTHORIZED`, `DB_POOL_MAX`, `DB_IDLE_TIMEOUT_MS`, `DB_CONNECTION_TIMEOUT_MS`
   - Solver: `SOLVER_SERVICE_URL`, `SOLVER_TIMEOUT_MS`
   - Optional coordinator bootstrap: `BOOTSTRAP_COORDINATOR_NAME`, `BOOTSTRAP_COORDINATOR_EMAIL`, `BOOTSTRAP_COORDINATOR_PASSWORD`
2. Install and start:
   ```powershell
   cd backend
   npm install
   node scripts/bootstrapCoordinator.js
   npm start
   ```

### 3. Python Solver (`backend/solver-service/`)

If PowerShell blocks `Activate.ps1`, run `Set-ExecutionPolicy -Scope Process Bypass` first in that terminal.

```powershell
cd backend/solver-service
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8001
```

### 4. Frontend (`frontend/`)
1. Copy `frontend/.env.example` to `frontend/.env` and set:
   - `VITE_API_URL` (default `http://localhost:5000`)
   - `VITE_USE_MOCKS` (`false` for the real backend, or `true` for standalone demo mode)
2. Install and start:
   ```powershell
   cd frontend
   npm install
   npm run dev
   ```

---

## Running Tests

### Backend (Node.js)
```powershell
cd backend
npm test
```

### Solver Service (Python)
```powershell
cd backend/solver-service
python -m unittest discover -s tests
```

### Frontend Build Check
```powershell
cd frontend
npm run build
```

---

## Benchmarks

Measured with 3 rounds over one 8-hour day on 2 CPU cores:

| Scenario | Scale | Result | Time |
| --- | --- | --- | --- |
| Small | 10 candidates, 4 interviewers, 3 rooms | All scheduled | 0.1s |
| Medium | 20 candidates, 6 interviewers, 5 rooms | All scheduled | 0.3s |
| Large | 30 candidates, 8 interviewers, 8 rooms | All scheduled | 0.6s |
| Larger | 50 candidates, 15 interviewers, 15 rooms | All scheduled | 2.1s |
| Overcrowded (small) | 20 candidates, 4 interviewers, 3 rooms | 38 of 60 scheduled | 0.6s |
| Overcrowded (large) | 100 candidates, 24 interviewers, 24 rooms | 280 of 300 scheduled | 20s |

### Edge cases tested
- **3 candidates requested the last free room at the same moment**: exactly 1 got it and 2 got `"No room is free at this time."`
- **Second candidate choosing a held slot**: refused
- **Hold expired before confirming**: refused, slot free again
- **Solver offline**: clear error with a Try again button

---

## Tools Used

- **Application stack**: React, Vite, React Router, FullCalendar, Express, Node.js, PostgreSQL (`pg`, `btree_gist`), FastAPI, Pydantic, Google OR-Tools CP-SAT
- **AI tools**: Antigravity, Claude, ChatGPT

---

## Limitations

- **No automatic rescheduling**: If a booking is cancelled or availability changes, interviews are not automatically re-assigned.
- **In-app notifications only**: Notifications are stored in the database and shown in the app's header bell; email or push notifications are not sent.
