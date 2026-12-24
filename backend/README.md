# TrialKeeper backend

## Create the first coordinator

The bootstrap script creates a coordinator only when no coordinator exists.
It never updates an existing account. Run it once from PowerShell:

```powershell
Set-Location ".\backend"
node .\scripts\bootstrapCoordinator.js
```

The script loads this backend's `.env` regardless of the current directory. It
asks for the coordinator name and email, then requests the password using a
hidden interactive prompt. The password is not echoed.

To supply the name and email using environment variables instead, set these
values for the current PowerShell process and start the script:

```powershell
$env:BOOTSTRAP_COORDINATOR_NAME = "Coordinator Name"
$env:BOOTSTRAP_COORDINATOR_EMAIL = "coordinator@example.com"
node .\scripts\bootstrapCoordinator.js
Remove-Item Env:\BOOTSTRAP_COORDINATOR_NAME
Remove-Item Env:\BOOTSTRAP_COORDINATOR_EMAIL
```

You can also set `BOOTSTRAP_COORDINATOR_PASSWORD` in a secure process
environment, but do not type a literal password into a command: it can be
retained in shell history. Prefer the hidden prompt, or use a secret manager
or protected process environment when automation requires a password variable.
Do not paste credentials into chat or commit them to source control.

## Database migrations (manual review & apply order)

Apply SQL files in order on a fresh database:
1. `000_create_users.sql` (idempotent; safe on existing databases that already have `users`)
2. `001_user_profiles_and_interviewer_availability.sql`
3. `002_interview_bookings_and_holds.sql`
4. `003_event_scheduling.sql`
5. `004_interval_bookings_and_event_links.sql` *(Phase 2: interval bookings, GiST overlap exclusion, cancellation, event/round links)*
6. `005_rooms.sql` *(Shared interview rooms, room_id on holds/bookings, GiST room overlap exclusion)*
7. `006_notifications.sql` *(Per-user notifications table and unread index)*
