# TrialKeeper Frontend

React + Vite frontend for TrialKeeper.

## Running the app

```bash
cd frontend
npm install
npm run dev
```

To create a production build:

```bash
npm run build
```

## Switching mock mode on and off

Edit `frontend/.env` (created from `frontend/.env.example`):

- **Mock mode ON** (no backend required):
  ```env
  VITE_USE_MOCKS=true
  ```
- **Mock mode OFF** (connects to real backend at `VITE_API_URL`, default `http://localhost:5000`):
  ```env
  VITE_API_URL=http://localhost:5000
  VITE_USE_MOCKS=false
  ```

Restart `npm run dev` after changing `.env`.

## Demo logins (mock mode)

All demo accounts use the password **`password123`**:

| Role | Email | Password |
| --- | --- | --- |
| Candidate | `candidate@trialkeeper.dev` | `password123` |
| Interviewer | `interviewer@trialkeeper.dev` | `password123` |
| Coordinator | `coordinator@trialkeeper.dev` | `password123` |
