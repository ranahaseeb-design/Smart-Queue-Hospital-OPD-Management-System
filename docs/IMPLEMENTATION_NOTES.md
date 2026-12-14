# Implementation notes: where the system differs from the FYP document

This page lists every place where the built system deliberately differs from, or adds to, the FYP
documentation ("Smart Digital Queue Management System for Hospital OPD with AI-Based Waiting Time
Prediction and Branch Recommendation"). Use it to update the report and to answer committee
questions. The API details live in [API_CONTRACT.md](API_CONTRACT.md) and the build history in
[UPGRADE_2026.md](UPGRADE_2026.md).

## Architecture

| FYP document | Built system | Why |
|---|---|---|
| MySQL 8.x database (system requirements table) | MongoDB (single-node replica set `rs0`), Mongoose models with the same tables / fields | The MERN stack was required; transactions need a replica set. The report's ER diagram still applies table-for-table. |
| Separate admin and staff web apps | One web app (`frontend/`, port 5174) with one login page and five role cards; doctor / staff screens in `frontend/src/staff`, patient screens in `frontend/src/patient` | One app for every login is simpler to run, explain and deploy. |
| Patients use a mobile app | Patients use the responsive **Patient Portal** in the web app on their phone: sign up, profile, get a token, live pass, appointments, visit history with feedback and notifications. There is no separate native app. | The project is delivered as a website; the portal works on any phone, laptop or kiosk browser without installing an app. |
| Start each service by hand | `npm run dev` (from the project folder or any sub-folder) starts MongoDB, the AI service, the backend and the dashboard | One command for demos. |

## AI and prediction (Section 4.1.2)

- **Model:** Random Forest regressor (scikit-learn) on the 14 features of Section 4.1.2, trained on a
  chronological 80 / 20 split. A new version is activated only if its MAE beats the Eq. 4.1
  baseline and the active model, and it is not worse than the baseline for any major department
  (Section 4.1.2). An exact tie with the active model counts as "not better", so the active model stays.
- **Scorecard (Model Management):** each version stores MAE, RMSE, R² and % within ±10 min for both
  the model and the Eq. 4.1 baseline on the same test rows, plus the feature importances and the
  accept / reject reason.
- **Cold start (Section 4.1.2):** a doctor with fewer than `COLD_START_MIN_CONSULTS` (default 30)
  completed consultations gets the Eq. 4.1 estimate even when a model is active.
- **Explain AI estimate (FR-06):** every token estimate carries its inputs (patients ahead, priority
  ahead, doctor's average consult time, start delay, baseline minutes, model adjustment) and why the
  baseline was used (`AI_UNAVAILABLE` or `COLD_START`). The patient pass shows this as "How was this
  estimate calculated?".
- **Estimates after a restart:** on start-up the backend re-predicts every queue that still has
  WAITING tokens, so stored estimates always come from the running model and rules.
- **Forecasts (FR-17):** the hourly forecast keeps the Random Forest unless the seasonal baseline's
  MAE is more than 2 % better in the back-test; every forecast row says which engine produced it.
- **Data:** there is no real hospital history yet, so the training data is synthetic and flagged
  `is_synthetic`: 60 days from `npm run seed`, or 90 days (configurable) from
  `ai-service/scripts/generate_dataset.py`, a simulation with documented real-life patterns
  (weekday and seasonal demand, morning rush, late doctors, breaks, emergencies, no-shows). Model
  metrics on it show that the pipeline works, not real-world accuracy (Section 4.1.2).

## Notifications and scheduled jobs

- **Wait shown as a range (FR-06):** every estimate is shown as a range (±20 %, at least ±5 min,
  e.g. "8–18 min"; "Under 5 min" for short waits) on the token pass, Get token, lobby board and in
  notification texts.
- **Forgot password (UC-01, alternative flow A2):** "Forgot password?" on the sign-in page e-mails a
  one-time link (`/reset-password?code=…`, valid 30 minutes; only a hash of the code is stored).
  Without an SMTP server (development) the link is shown on screen so the flow can be demonstrated.
- **Browser notifications (FR-11):** a patient can press "Turn on alerts" on the token pass; queue
  notifications then also appear as system notifications (browser Notification API), so "It's your
  turn" is seen when the tab is in the background.
- **In-app notifications (FR-11)** for token issue, turn approaching, called / skipped / recalled,
  big estimate changes, appointment confirmation, cancellation and **reminders** (one reminder
  `APPOINTMENT_REMINDER_MINUTES`, default 60, before a booked slot). Patients see them under
  **Notifications** with an unread badge. E-mail is sent too when an SMTP server is configured.
- **Scheduled retraining (FR-22):** Model Management → "Automatic retraining" (off / every day /
  every week at a chosen hour). A scheduled run uses the same acceptance rules as a manual retrain.

## Queue rules

- **Queue order (FR-13):** priority level (emergency > elderly / differently-abled > normal), then
  issue time. A checked-in appointment joins at its check-in time like a walk-in; it is not placed
  ahead of walk-ins. (An earlier contract draft said appointments go first; that was not built.)
- **Token switch (FR-09, Section 4.1.2):** the system never moves a token on its own. The patient
  presses "Switch my token here" on the pass; the new token is issued first and the old one is then
  cancelled, so a refused switch leaves the original token untouched.
- **Doctor availability:** the doctor list says *why* a doctor cannot take a token now: session
  full (max patients reached), session ended, not scheduled today.
- **Hospital time:** all times are Asia/Karachi wall-clock time; the dashboard uses the hospital clock
  for "today" even when the laptop is set to another time zone.

## Demo-only features (not in the FYP scope)

These exist only for presentations and are off in production (`DEMO_TOOLS=false` or
`NODE_ENV=production`):

- `DEMO_ALWAYS_OPEN=true` treats every doctor's session as open at any hour, so the system can be
  shown in the evening. In this mode the estimate adds no "wait until the session starts" delay,
  and a session that has ended counts 60 minutes of remaining capacity in the congestion ratio.
- Walk-in kiosk check-in without an account (`POST /auth/guest`).
- **Demo load simulator** (`POST /demo/load-queue`): adds up to 10 demo patients to a doctor's queue
  through the normal token path, so a busy queue and the branch recommendation can be shown. It is
  hidden unless "Demo tools for presentations" is turned on under the role cards on the login page
  (saved per browser).

## Additions beyond the FYP document (presentation)

These change how the system is presented, not what it does; each shows real data from the system.

- **Public product page** (`/` signed out, `/welcome`): live rooms, branch routing from real waits,
  a role switcher, and a demo of one doctor call (marked "Demo"; nothing is sent).
- **Sign-in status panel:** server uptime (`GET /api/health` `uptimeSeconds`), waiting patients,
  rooms and the active model; an offline server is shown as offline, never with sample data.
- **QR code on the token pass** (opens the live pass on another phone) and the **lobby TV ticker**
  (live department waits plus standing notices).
- **Space** calls the next patient on the doctor console (as well as N).
- **Smart OPD Care Navigator** (AI patient assistant; this one adds behaviour): a chat drawer
  ("Ask Smart OPD AI") on the product page, sign-in page and Patient Portal. Claude
  (`claude-opus-5-5`, Anthropic Messages API) answers with live tools: the patient's tokens, the
  Eq. 4.2 branch ranking (Random Forest wait + haversine + congestion), symptom → department routing
  (Cardiology, Dermatology, Pediatrics, ENT, Orthopedics, General Medicine), a booking proposal the
  patient confirms (normal `POST /tokens`) and OPD timings from the doctor schedules plus the
  documents to bring. English and Roman Urdu. Emergency red flags are fixed rules (Emergency Alert
  card with Rescue 1122 / Edhi 115), never the model; it states it routes and does not diagnose.
  It also lists branches and doctors (today's availability and predicted wait), shows the patient's
  appointments and proposes cancelling a waiting token. Answers stream (SSE, Stop button); each can
  be copied, read aloud, rated (stored in `assistant_feedback`, admin summary endpoint) or
  regenerated; voice input uses the browser's speech recognition where available.
  Needs `ANTHROPIC_API_KEY` in `backend/.env` for open-topic questions; without it an offline
  engine (`services/assistant/conversation.js`: small talk, FAQ, entity extraction) answers
  greetings, "how are you", how-it-works questions and every live-data question, and the drawer
  shows "chat AI offline".

## Not implemented

- SMS (optional in the proposal) and phone push through Firebase: the web app uses in-app,
  browser and e-mail notifications instead.
- A separate native mobile app (patients use the responsive Patient Portal).
- Production hardening (HTTPS, secure token storage) is described in the backend README but not set up.
