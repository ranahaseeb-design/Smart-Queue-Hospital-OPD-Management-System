# Smart OPD — Web app (frontend)

One React web app for every user of the *Smart Digital Queue Management System for Hospital
OPD*: patients, doctors, lab / pharmacy staff, branch administrators and hospital
administrators. It talks only to the backend REST API and Socket.IO channel described in
[`docs/API_CONTRACT.md`](../docs/API_CONTRACT.md); it never calls the AI service directly.

| | |
|---|---|
| Stack | Vite, React 18 (JavaScript), react-router-dom, socket.io-client, Recharts, framer-motion, plain CSS |
| Dev server | <http://localhost:5174> |
| Backend | `VITE_API_URL` (default `http://localhost:4000`) |
| Tests | Vitest + Testing Library (`npm test`) |

## Run

The usual way is `npm run dev` in the project root (starts MongoDB, AI service, backend and this
app). This app alone:

```bash
cd frontend
npm install
npm run dev:vite        # http://localhost:5174
npm test                # unit and component tests
npm run build           # production build into dist/
```

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_URL` | `http://localhost:4000` | Backend origin (REST under `/api`, socket on the same origin) |
| `VITE_HOSPITAL_TZ` | `Asia/Karachi` | Hospital time zone, so "today" and clocks follow hospital time on any laptop |

## Folders (`src/`)

| Folder | What is in it |
|---|---|
| `RootApp.jsx` | Chooses the screens by role after sign-in; public routes `/login`, `/reset-password`, `/display`, `/welcome` |
| `pages/` | Sign-in page (five role cards, forgot password), reset password, admin pages |
| `patient/` | Patient Portal: Get token, live token pass, Appointments, My visits, Notifications, Profile |
| `staff/` | Doctor / lab / pharmacy queue console (imported as `@staff/...`) |
| `display/` | Lobby TV board (`/display`, no sign-in, no patient names) |
| `landing/` | Product page shown at `/` when signed out |
| `assistant/` | Care Navigator chat drawer |
| `api/`, `context/`, `hooks/`, `utils/` | REST client, sign-in / scope / real-time contexts, shared helpers |

## Screens per role

| Role | Screens |
|---|---|
| Patient | Get token (area → department → branch → doctor, estimated wait range, busy-queue recommendation with one-click switch), live token pass (position, wait range, "Now serving", linked lab / pharmacy tokens, turn on alerts), Appointments (book, reschedule, cancel, check in), My visits (history, one rating per visit), Notifications, Profile |
| Doctor / staff | My queue: Call next, Start, Complete (and refer to lab / pharmacy), Skip, Recall, Transfer, Priority; only the actions that are possible now are shown |
| Branch / hospital admin | Overview (6 live figures, department table, alerts, branches, service points), Branches, Departments, Doctors, Schedules, Service points, Users, Reports (CSV), Forecasts, Workload, Feedback, Settings; Model Management (hospital admin only) |

Branch admins only see their own branch; hospital admins can pick a branch or "All branches".

## How it works

- **Sign-in:** `POST /api/auth/login` with the chosen role card; the backend refuses a mismatch.
  Each role keeps its own session in the browser, so several roles can be open in different tabs.
- **Real time:** one Socket.IO connection per tab. Screens re-fetch on `queue:updated`,
  `token:updated`, `notification` and `alert`; while the socket is down they poll instead.
- **Wait estimates** are always shown as a range (`utils/format.js` `waitRange`): ±20 %, at least
  ±5 min, "Under 5 min" for short waits (FR-06).

## Security notes for production

This build is set up for a university project and local development. Before a real deployment,
move the session token from `localStorage` to an `HttpOnly`, `Secure` cookie (or short-lived
tokens), serve everything over HTTPS / WSS, and add a Content Security Policy.
