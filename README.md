# Smart Digital Queue Management System for Hospital OPD

AI-based waiting-time prediction and branch recommendation for multi-branch hospital
Out-Patient Departments (Final Year Project, BSSE 2023–27, University of Lahore).
Requirements: *Smart_OPD_Queue_Management_FYP_Phase1_Documentation_V2* (FR-01 … FR-22, SR-01 … SR-26).

Patients get a digital OPD token from their phone, follow their place in the queue live and see
an estimated wait range. Doctors and lab / pharmacy staff call patients from a queue console.
Administrators manage branches and doctors, watch live load, and read reports, forecasts and
staffing recommendations.

## Project structure

```
smart hospital system/
├── backend/        REST API + real-time channel     Node.js, Express, Socket.IO, MongoDB   :4000
├── ai-service/     Waiting-time AI (internal)       Python, FastAPI, scikit-learn RF      :8000
├── frontend/       One web app for every role       React, Vite                           :5174
├── database/       MongoDB design (collections, indexes)
├── docs/           API contract and notes on differences from the proposal
├── scripts/        End-to-end smoke test
└── start-all.js    One command that starts everything (npm run dev)
```

```
Browser (patients, doctors, staff, admins)
        │  HTTPS/JSON + Socket.IO
        ▼
Backend (:4000) ──► AI service (:8000, internal only)
        │
        ▼
MongoDB (replica set rs0)
```

If the AI service is down or has no trained model, the backend falls back to the queueing
baseline (Eq. 4.1), a JavaScript branch ranking and a seasonal-baseline forecast, so queue
operations never depend on the AI layer.

### Backend (`backend/src`)

Layers: **routes** (HTTP only: read the request, validate, call a service) → **services**
(business rules) → **db** (Mongoose models). Each route file is one resource of the API
(Appendix A); each service is one module of Table 4.1.

| Route file | Endpoints | Service (Table 4.1 module) |
|---|---|---|
| `auth.js` | register, login, forgot / reset password, profile | `userService` (API layer & auth) |
| `browse.js` | branches, departments, doctors | `scheduleService` (Master Data) |
| `tokens.js` | get, cancel, switch, call / start / skip / recall / complete / transfer / priority | `queueService` (Queue & Token) |
| `servicePoints.js` | a staff member's rooms / counters and their live queue | `queueService` |
| `recommendations.js` | branch recommendation | `recommendationService` + AI `ranking.py` |
| `appointments.js` | slots, book, reschedule, cancel, check in | `appointmentService` (Appointment) |
| `visits.js` | visit history, feedback, linked lab / pharmacy tokens | `visitService`, `queueService` |
| `notifications.js` | in-app notifications | `notificationService` (Notification) |
| `display.js` | public waiting-room board | `displayService` |
| `admin.js` | master data CRUD, dashboard, alerts, reports, forecasts, workload, feedback, settings, models | `masterDataService`, `analyticsService`, `forecastService` (Analytics & Reporting) |
| `assistant.js` | Smart OPD Care Navigator chat | `services/assistant/*` |
| `demo.js` | `POST /demo/load-queue` (presentations only) | `queueService` |

Waiting-time prediction (AI Prediction Module): `featureBuilder.js` builds the feature vector,
`predictionService.js` asks the AI service and falls back to Eq. 4.1. Live updates (Real-Time
Update Channel): `realtime.js`.

### Frontend (`frontend/src`)

| Folder | Screens |
|---|---|
| `pages/` | Sign-in (all five login types), reset password, admin pages |
| `patient/` | Patient Portal: get token, live token pass, appointments, visits, notifications, profile |
| `staff/` | Doctor / lab / pharmacy queue console (imported as `@staff/...`) |
| `display/` | Lobby TV board (`/display`, public) |
| `landing/` | Product page (`/` when signed out) |
| `assistant/` | Care Navigator chat drawer |

## Run it: `npm run dev`

Requirements: Node.js 22.13+, MongoDB 6.0+ as replica set `rs0`, Python 3.11+ (optional, for the
AI service). In the project root:

```bash
npm run dev
```

`start-all.js` starts MongoDB (if needed), the AI service, the backend and the web app, and
installs missing `node_modules` on the first run. Open <http://localhost:5174>.

First time only, seed the demo data (3 Lahore branches, 28 doctors, about 60 days of synthetic
history; this recreates the `smart_opd` database):

```bash
cd backend
npm run setup     # creates backend/.env with a random JWT secret
npm run seed
```

AI service on its own: `cd ai-service && pip install -r requirements.txt && uvicorn app.main:app --port 8000`.

**Training data.** `npm run seed` already adds 60 days of history. For a fuller, more realistic
dataset, generate it in Python and train the model on it (details in
[ai-service/README.md](ai-service/README.md#dummy-dataset-training-data)):

```bash
cd ai-service
python scripts/generate_dataset.py     # 90 days of realistic OPD history -> MongoDB + data/opd_wait_dataset.csv
python scripts/train_cli.py            # train the Random Forest (or Admin › Model Management › Retrain)
python scripts/train_cli.py forecast   # refresh the congestion forecasts
```

## Demo accounts

Development only, created by `npm run seed`. Pick the matching card on the sign-in page; in
development each card has a "Fill" button.

| Role | Login | Password |
|---|---|---|
| Hospital Admin | `admin@opd.test` | `Admin@123` |
| Branch Admin (Model Town) | `branchadmin@opd.test` | `Admin@123` |
| Doctor | `doctor1@opd.test` … `doctor28@opd.test` | `Staff@123` |
| Lab staff | `lab1@opd.test` | `Staff@123` |
| Pharmacy staff | `pharmacy1@opd.test` | `Staff@123` |
| Patient | `patient@opd.test` (phone `03001234567`) | `Patient@123` |

`DEMO_ALWAYS_OPEN=true` lets doctors accept patients at any hour of a scheduled day, so the demo
works outside clinic hours. **Demo tools** (switch under the sign-in cards) adds a "Demo load
simulator" to the Patient Portal that puts 5 demo patients into a doctor's queue.

## Requirements coverage

| Requirement | Where |
|---|---|
| FR-01 registration, login (+ forgot / reset password, UC-01 A2) | `routes/auth.js`, `userService.js`; sign-in page, `ResetPasswordPage.jsx` |
| FR-02 branch, department, doctor selection | `routes/browse.js`; Patient Portal › Get token |
| FR-03 remote token | `queueService.issueOpdToken`; Get token |
| FR-04 linked lab and pharmacy tokens | `queueService.issueLinkedToken`, `routes/visits.js`; doctor console |
| FR-05 real-time queue status | `realtime.js` (Socket.IO); token pass, console, lobby board |
| FR-06 AI wait prediction shown as a range | `featureBuilder.js`, `predictionService.js`, ai-service `predictor.py` |
| FR-07 live re-prediction | `predictionService.repredictQueue` after every queue change |
| FR-08, FR-09 branch recommendation and switch | `recommendationService.js`, ai-service `ranking.py` (Eq. 4.2) |
| FR-10 appointments | `appointmentService.js`; Patient Portal › Appointments |
| FR-11 notifications | `notificationService.js` (in-app + e-mail via SMTP); browser notifications in the Patient Portal |
| FR-12, FR-13 queue operations, priority | `queueService.js`; doctor / staff console |
| FR-14 master data | `masterDataService.js`; Admin › Branches, Departments, Doctors, Schedules, Service points, Users |
| FR-15 live monitoring | `analyticsService.dashboard`; Admin › Overview |
| FR-16 reports (CSV) | `analyticsService` reports; Admin › Reports |
| FR-17 congestion forecasts and alerts (Eq. 4.3) | `forecastService.js`, ai-service `forecasting.py`; Admin › Forecasts |
| FR-18 workload recommendations | `analyticsService.workloadAndRecommendations`; Admin › Workload |
| FR-19, FR-20 visit history and feedback | `visitService.js`; Patient Portal › My visits; Admin › Feedback |
| FR-21 queue event log | `queue_events`, written in the same transaction as every status change |
| FR-22 model retraining and activation | ai-service `training.py`; Admin › Model Management |

## Tests

| Component | Command | Suite |
|---|---|---|
| Backend | `cd backend && npm test` | 150 tests (node:test + supertest, temporary MongoDB databases) |
| AI service | `cd ai-service && pytest` | 47 tests |
| Web app | `cd frontend && npx vitest run` | 246 tests |
| End-to-end smoke | `node scripts/e2e-smoke.mjs` (backend running) | patient → doctor → lab → admin |

## Status and limitations

- **Synthetic data.** The seed history is simulated and flagged `is_synthetic`. Model metrics on
  it show that the pipeline works, not real-world accuracy (Section 4.1.2).
- **Database:** the proposal's system requirements name MySQL 8.x; this MERN build uses MongoDB.
  Other differences are listed in [docs/IMPLEMENTATION_NOTES.md](docs/IMPLEMENTATION_NOTES.md).
- **Notifications:** in-app, browser notifications (when the patient allows them) and e-mail
  (when `SMTP_HOST` is set). SMS is optional in the proposal and not implemented.
- **Mobile:** patients use the responsive web Patient Portal on their phones; there is no
  separate native app.
- **Care Navigator** (AI chat) needs your own `ANTHROPIC_API_KEY` in `backend/.env`; without it
  an offline engine answers from the live queue data.
