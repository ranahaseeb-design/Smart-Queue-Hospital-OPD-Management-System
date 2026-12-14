"""Generate a realistic dummy OPD dataset, load it into the database and save it as a CSV.

Why: the AI model (Section 4.1.2) learns waiting times from past OPD visits. A new project has no
real hospital history, so this script simulates several months of OPD days that behave like a
real Lahore hospital (see the SETTINGS below), and writes them exactly the way the live backend
does, so the dashboards, reports, forecasts and model training all work on it.

How it works, day by day and doctor by doctor:
  1. Patients arrive during the doctor's session (more in the morning, more on Mondays, more in
     the winter flu season) and get a token (some are elderly / differently-abled = priority).
  2. The doctor starts a little late, calls patients in queue order (priority first, then arrival),
     takes a break now and then, and each consultation takes a random time around the doctor's
     own speed. Some patients are absent when called (skipped, sometimes recalled), some leave
     (cancelled), some get an emergency priority, some come with an appointment.
  3. After the consultation many patients get a linked LAB and / or PHARMACY token (FR-04).
  4. For every token we record the 14 features the backend would have seen when the token was
     issued (same rules as backend/src/services/featureBuilder.js) and the real wait that followed
     (called time - issue time). That pair (features -> real wait) is one training example.

Every generated token is flagged is_synthetic = true. Real tokens (made through the app) and
today's queues are never touched. Run it again to regenerate; the old synthetic history is replaced.

Usage (from the ai-service folder, with MongoDB running and `npm run seed` done once):

    python scripts/generate_dataset.py                # 90 days -> MongoDB + data/opd_wait_dataset.csv
    python scripts/generate_dataset.py --days 120 --random-seed 7
    python scripts/train_cli.py                       # train the Random Forest on the new data
    python scripts/train_cli.py forecast              # refresh the congestion forecasts
"""

from __future__ import annotations

import argparse
import bisect
import math
import sys
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app import db as app_db  # noqa: E402
from app.config import settings  # noqa: E402
from app.features import FEATURES, baseline_minutes  # noqa: E402

# =============================================================================================
# SETTINGS: how the simulated hospital behaves. Change these to explore "what if" scenarios.
# =============================================================================================

# Per specialty: average consultation minutes, how busy the specialty is (1.0 = normal), and the
# share of patients sent to the lab.
SPECIALTY = {
    "General Medicine": {"consult": 9.0, "demand": 1.10, "lab": 0.35},
    "Cardiology": {"consult": 13.0, "demand": 0.95, "lab": 0.55},
    "Dermatology": {"consult": 7.0, "demand": 0.85, "lab": 0.10},
    "ENT": {"consult": 8.0, "demand": 0.90, "lab": 0.15},
    "Orthopedics": {"consult": 10.0, "demand": 0.95, "lab": 0.30},
    "Pediatrics": {"consult": 9.5, "demand": 1.05, "lab": 0.25},
}
DEFAULT_SPECIALTY = {"consult": 10.0, "demand": 1.0, "lab": 0.25}

# Monday is the busiest day (weekend backlog), Sunday the quietest. Index = ISO weekday (1 = Monday).
WEEKDAY_DEMAND = {1: 1.30, 2: 1.10, 3: 1.00, 4: 1.00, 5: 0.85, 6: 1.05, 7: 0.75}

# Seasons in Lahore: winter flu / smog (Dec-Feb) and summer heat (Jun-Aug) bring more patients.
SEASON_DEMAND = {
    "winter": {"months": {12, 1, 2}, "General Medicine": 1.15, "Pediatrics": 1.20, "ENT": 1.15},
    "summer": {"months": {6, 7, 8}, "General Medicine": 1.15, "Pediatrics": 1.10, "Dermatology": 1.20},
}

# Share of the session capacity that is used on an ordinary day (morning OPDs are fuller).
MORNING_UTILISATION = 0.62
EVENING_UTILISATION = 0.50

# Arrival pattern relative to the session start: (from minute, to minute, weight). Patients start
# queueing before the doctor arrives and the first two hours are the rush.
ARRIVALS_MORNING = [(-45, 0, 1.0), (0, 120, 2.2), (120, 210, 1.3), (210, 315, 0.6)]
ARRIVALS_EVENING = [(-30, 0, 0.5), (0, 120, 0.8), (120, 300, 1.6), (300, 435, 0.9)]

# Doctors' personal speed: each doctor is 20 % faster to 25 % slower than the specialty average.
DOCTOR_SPEED_RANGE = (0.80, 1.25)
CONSULT_SPREAD = 0.35  # log-normal spread of one consultation (some are quick, some long)
ELDERLY_CONSULT_FACTOR = 1.20  # elderly / differently-abled patients take longer
EMERGENCY_CONSULT_FACTOR = 1.40
RUSH_QUEUE_LENGTH = 15  # with this many waiting the doctor speeds up ...
RUSH_CONSULT_FACTOR = 0.85  # ... to 85 % of the normal time

DOCTOR_LATE_MINUTES = 8  # average late start
DOCTOR_VERY_LATE_CHANCE = 0.05  # traffic / ward round: 30-45 minutes late
MONDAY_EXTRA_LATE_MINUTES = 5
BREAK_CHANCE = 0.40  # tea break of 10-20 minutes in the middle of a session
FRIDAY_PRAYER_BREAK = (13 * 60, 13 * 60 + 45)  # Jummah: no patients called 13:00-13:45

CHANCE = {
    "priority_patient": 0.12,  # elderly or differently-abled patient (priority level 1)
    "emergency": 0.025,  # staff marks the patient as an emergency after issue (level 2)
    "cancel": 0.03,  # patient leaves before being called
    "absent_when_called": 0.05,  # skipped by the doctor ...
    "recall": 0.50,  # ... and recalled later if they come back
    "appointment": 0.08,  # patient booked an appointment and checks in
    "appointment_no_show": 0.40,  # per doctor-day: one booked slot nobody comes for
    "pharmacy": 0.55,  # linked pharmacy token after the consultation
    "counter_absent": 0.02,
    "feedback": 0.30,  # patient rates the visit
}
COUNTER_SERVICE_MINUTES = {"LAB": 5.5, "PHARMACY": 2.8}
COUNTER_OPENS = 8 * 60

FEEDBACK_COMMENTS = {
    5: ["Very quick, thank you.", "The live token update was very helpful.", "Excellent service."],
    4: ["Good experience overall.", "Doctor was very kind.", "Waiting time was reasonable."],
    3: ["Okay, but the wait was a bit long.", "Average experience."],
    2: ["Waited too long.", "Queue moved slowly."],
    1: ["Very long wait, not happy.", "Doctor came very late."],
}

# Backend constants (must match backend/src/services/predictionService.js).
ROLLING_WINDOW = 30  # doctors' average consult time = mean of their last 30 consultations
DEFAULT_SERVICE_MINUTES = {"OPD": 10.0, "LAB": 6.0, "PHARMACY": 3.0}
INTERRUPTION_EVENTS = {"SKIPPED", "RECALLED", "PRIORITY_SET"}
CSV_PATH = Path(__file__).resolve().parents[1] / "data" / "opd_wait_dataset.csv"


# =============================================================================================
# Data structures
# =============================================================================================


@dataclass
class Token:
    """One simulated token. Times are minutes after midnight (hospital time) of `day`."""

    seq: int
    day: date
    queue_type: str  # OPD / LAB / PHARMACY
    service_point_id: int
    branch_id: int
    patient_id: int
    visit_id: int
    issued: float
    priority: int  # priority at issue: 0 normal, 1 elderly / differently-abled
    doctor: dict | None = None  # None for LAB / PHARMACY
    appointment: dict | None = None
    emergency_at: float | None = None  # becomes priority 2 at this minute (if still waiting)
    cancel_at: float | None = None
    emergency_set: float | None = None  # minute the staff actually set priority 2
    changes: list = field(default_factory=list)  # [(minute, status)]
    events: list = field(default_factory=list)  # [(minute, type, performed_by, note)]
    id: int = 0
    number: int = 0

    def __post_init__(self) -> None:
        self.changes.append((self.issued, "WAITING"))

    def change(self, minute: float, status: str, event: str, by: int | None, note: str | None = None) -> None:
        self.changes.append((minute, status))
        self.events.append((minute, event, by, note))

    # --- state of the token at a given minute (used to rebuild what the system saw) ---
    def status_at(self, minute: float) -> str:
        i = bisect.bisect_right([c[0] for c in self.changes], minute) - 1
        return self.changes[i][1] if i >= 0 else "NOT_ISSUED"

    def priority_at(self, minute: float) -> int:
        if self.emergency_set is not None and self.emergency_set <= minute:
            return 2
        return self.priority

    @property
    def called(self) -> float | None:
        return next((m for m, s in self.changes if s == "CALLED"), None)

    @property
    def completed(self) -> float | None:
        return next((m for m, s in self.changes if s == "COMPLETED"), None)

    @property
    def final_status(self) -> str:
        return self.changes[-1][1]


# =============================================================================================
# 1. Read the hospital set-up (branches, doctors, schedules) created by `npm run seed`
# =============================================================================================


def load_hospital(db) -> dict:
    users = {u["_id"]: u for u in db.users.find({}, {"full_name": 1, "role": 1, "email": 1, "priority_category": 1})}
    departments = {d["_id"]: d for d in db.departments.find({"is_active": True})}
    rooms = {sp["_id"]: sp for sp in db.service_points.find({"is_active": True})}
    doctors = []
    for d in db.doctors.find({"is_active": True}):
        dept = departments.get(d["department_id"])
        if not dept:
            continue
        profile = SPECIALTY.get(dept["specialty"], DEFAULT_SPECIALTY)
        doctors.append(
            {
                "id": d["_id"],
                "user_id": d["user_id"],
                "name": users.get(d["user_id"], {}).get("full_name", f"Doctor {d['_id']}"),
                "department_id": dept["_id"],
                "department": dept.get("name") or dept["specialty"],
                "specialty": dept["specialty"],
                "branch_id": dept["branch_id"],
                "profile": profile,
            }
        )
    schedules = {}
    for s in db.doctor_schedules.find({}):
        if s["service_point_id"] in rooms:
            schedules.setdefault((s["doctor_id"], s["day_of_week"]), []).append(s)
    staff_of_point = {}
    for a in db.staff_assignments.find({}):
        staff_of_point.setdefault(a["service_point_id"], a["user_id"])
    counters = {(sp["branch_id"], sp["type"]): sp["_id"] for sp in rooms.values() if sp["type"] in ("LAB", "PHARMACY")}
    patients = [u for u in users.values() if u["role"] == "PATIENT" and not u.get("email")]
    demo_patient = next((u for u in users.values() if u.get("email") == "patient@opd.test"), None)
    branches = {b["_id"]: b["name"] for b in db.branches.find({})}
    if not doctors or not schedules or not patients:
        raise SystemExit("No hospital set-up found. Run `cd backend && npm run seed` first.")
    return {
        "doctors": doctors,
        "schedules": schedules,
        "staff_of_point": staff_of_point,
        "counters": counters,
        "normal_patients": [p for p in patients if p.get("priority_category", "NONE") == "NONE"],
        "priority_patients": [p for p in patients if p.get("priority_category", "NONE") != "NONE"],
        "demo_patient": demo_patient,
        "branches": branches,
    }


# =============================================================================================
# 2. Simulate one OPD day
# =============================================================================================


class Simulator:
    def __init__(self, hospital: dict, rng: np.random.Generator) -> None:
        self.h = hospital
        self.rng = rng
        self.seq = 0
        self.next_visit = 1
        self.next_appointment = 1
        # Each doctor's true personal speed and the average the hospital currently believes in
        # (starts at the specialty average and is updated every night from the last 30 consults).
        self.true_speed = {d["id"]: d["profile"]["consult"] * rng.uniform(*DOCTOR_SPEED_RANGE) for d in hospital["doctors"]}
        self.believed_avg = {d["id"]: d["profile"]["consult"] for d in hospital["doctors"]}
        self.consults = {d["id"]: [] for d in hospital["doctors"]}
        self.counter_durations: dict[int, list] = {}

    def chance(self, name: str) -> bool:
        return self.rng.random() < CHANCE[name]

    def pick_patient(self, used: set, priority: bool) -> dict:
        pool = self.h["priority_patients"] if priority and self.h["priority_patients"] else self.h["normal_patients"]
        for _ in range(50):
            p = pool[self.rng.integers(len(pool))]
            if p["_id"] not in used:
                used.add(p["_id"])
                return p
        return pool[self.rng.integers(len(pool))]

    def new_visit(self) -> int:
        self.next_visit += 1
        return self.next_visit - 1

    def new_token(self, **kwargs) -> Token:
        self.seq += 1
        return Token(seq=self.seq, **kwargs)

    # ---- how many patients come to this doctor today ----
    def expected_patients(self, doctor: dict, day: date, start: int, end: int, max_patients: int) -> int:
        morning = start < 12 * 60
        capacity = (end - start) / self.true_speed[doctor["id"]]
        demand = capacity * (MORNING_UTILISATION if morning else EVENING_UTILISATION)
        demand *= WEEKDAY_DEMAND[day.isoweekday()] * doctor["profile"]["demand"]
        for season in SEASON_DEMAND.values():
            if day.month in season["months"]:
                demand *= season.get(doctor["specialty"], 1.0)
        demand *= self.rng.uniform(0.85, 1.15)  # day-to-day noise
        return int(np.clip(round(demand), 5, max_patients))

    def arrival_minutes(self, start: int, count: int) -> list[float]:
        bands = ARRIVALS_MORNING if start < 12 * 60 else ARRIVALS_EVENING
        weights = np.array([w * (b - a) for a, b, w in bands], dtype=float)
        chosen = self.rng.choice(len(bands), size=count, p=weights / weights.sum())
        minutes = [start + bands[i][0] + self.rng.uniform(0, bands[i][1] - bands[i][0]) for i in chosen]
        return sorted(round(m, 2) for m in minutes)

    def consult_minutes(self, doctor: dict, tok: Token, waiting: int, now: float) -> float:
        mean = self.true_speed[doctor["id"]]
        level = tok.priority_at(now)
        if level == 2:
            mean *= EMERGENCY_CONSULT_FACTOR
        elif level == 1:
            mean *= ELDERLY_CONSULT_FACTOR
        if waiting >= RUSH_QUEUE_LENGTH:
            mean *= RUSH_CONSULT_FACTOR
        sigma = CONSULT_SPREAD
        value = self.rng.lognormal(math.log(mean) - sigma * sigma / 2, sigma)
        return float(np.clip(value, 2, 45))

    def doctor_session(self, doctor: dict, day: date, schedule: dict, used: set, demo_patient: dict | None) -> tuple[list, list]:
        """One doctor's session: returns (tokens, appointments)."""
        rng = self.rng
        start = minutes_of(schedule["start_time"])
        end = minutes_of(schedule["end_time"])
        room = schedule["service_point_id"]
        staff = doctor["user_id"]
        arrivals = self.arrival_minutes(start, self.expected_patients(doctor, day, start, end, schedule["max_patients"]))

        tokens, appointments, used_slots = [], [], set()
        demo_index = len(arrivals) // 2 if demo_patient else -1
        for i, minute in enumerate(arrivals):
            is_demo = i == demo_index
            patient = demo_patient if is_demo else self.pick_patient(used, self.chance("priority_patient"))
            appointment = None
            if not is_demo and self.chance("appointment") and start - 30 <= minute <= end - 60:
                slot = max(start, math.ceil((minute + rng.integers(5, 21)) / 15) * 15)
                if slot + 15 <= end and slot not in used_slots:
                    used_slots.add(slot)
                    appointment = {"id": self.next_appointment, "patient_id": patient["_id"], "slot": slot}
                    self.next_appointment += 1
            tok = self.new_token(
                day=day, queue_type="OPD", service_point_id=room, branch_id=doctor["branch_id"],
                patient_id=patient["_id"], visit_id=self.new_visit(), issued=minute,
                priority=0 if patient.get("priority_category", "NONE") == "NONE" else 1,
                doctor=doctor, appointment=appointment,
            )
            note = f"Checked in for appointment #{appointment['id']}" if appointment else None
            tok.events.append((minute, "ISSUED", patient["_id"], note))
            if not is_demo:
                if self.chance("emergency"):
                    tok.emergency_at = minute + rng.uniform(1, 4)
                if self.chance("cancel"):
                    tok.cancel_at = minute + rng.uniform(5, 60)
            tokens.append(tok)

        # ---- the consultation room, minute by minute ----
        late = rng.exponential(DOCTOR_LATE_MINUTES) + (MONDAY_EXTRA_LATE_MINUTES if day.isoweekday() == 1 else 0)
        if rng.random() < DOCTOR_VERY_LATE_CHANCE:
            late = rng.uniform(30, 45)
        clock = start + late
        breaks = []
        if day.isoweekday() == 5 and start <= FRIDAY_PRAYER_BREAK[0] < end:
            breaks.append(FRIDAY_PRAYER_BREAK)
        elif rng.random() < BREAK_CHANCE:
            b = rng.uniform(start + 90, max(start + 91, end - 90))
            breaks.append((b, b + rng.uniform(10, 20)))

        nxt, waiting, recalls = 0, [], []
        while True:
            for b_start, b_end in breaks:  # no one is called during a break
                if b_start <= clock < b_end:
                    clock = b_end
            while nxt < len(tokens) and tokens[nxt].issued <= clock:
                waiting.append(tokens[nxt])
                nxt += 1
            for w in list(waiting):  # patients who gave up and left
                if w.cancel_at is not None and w.cancel_at <= clock:
                    w.change(w.cancel_at, "CANCELLED", "CANCELLED", w.patient_id)
                    waiting.remove(w)
            # emergencies are marked while the patient is still waiting
            for w in waiting:
                if w.emergency_at is not None and w.emergency_at <= clock and w.emergency_set is None:
                    w.emergency_set = w.emergency_at
                    w.events.append((w.emergency_at, "PRIORITY_SET", staff, "Level 2: Emergency case"))
            recalled = next((r for r in recalls if r[1] <= clock), None)
            if recalled:
                recalls.remove(recalled)
                tok = recalled[0]
            elif waiting:
                waiting.sort(key=lambda t: (-t.priority_at(clock), t.issued, t.seq))
                tok = waiting.pop(0)
            else:
                upcoming = [tokens[nxt].issued + rng.uniform(1, 3)] if nxt < len(tokens) else []
                upcoming += [r[1] for r in recalls]
                if not upcoming:
                    break
                clock = max(clock, min(upcoming))
                continue

            tok.change(clock, "CALLED", "RECALLED" if recalled else "CALLED", staff)
            if not recalled and tok.patient_id != (demo_patient or {}).get("_id") and self.chance("absent_when_called"):
                skip = clock + rng.uniform(1.5, 3)
                tok.change(skip, "SKIPPED", "SKIPPED", staff)
                clock = skip
                if self.chance("recall"):
                    recalls.append((tok, skip + rng.uniform(10, 40)))
                continue
            started = clock + rng.uniform(0.5, 2)
            done = started + self.consult_minutes(doctor, tok, len(waiting), clock)
            tok.change(started, "IN_SERVICE", "STARTED", staff)
            tok.change(done, "COMPLETED", "COMPLETED", staff)
            clock = done + rng.uniform(0, 1)

        close_day(tokens, room)

        # ---- appointments of this session ----
        for tok in tokens:
            if tok.appointment:
                status = {"COMPLETED": "COMPLETED", "CANCELLED": "CANCELLED", "NO_SHOW": "NO_SHOW"}.get(tok.final_status, "CHECKED_IN")
                appointments.append({**tok.appointment, "doctor_id": doctor["id"], "status": status,
                                     "updated": tok.changes[-1][0], "booked_until": tok.issued})
        if rng.random() < CHANCE["appointment_no_show"]:
            slot = start + 15 * int(rng.integers(0, max(1, (end - start) // 15)))
            if slot not in used_slots:
                patient = self.pick_patient(used, False)
                appointments.append({"id": self.next_appointment, "patient_id": patient["_id"], "slot": slot,
                                     "doctor_id": doctor["id"], "status": "NO_SHOW", "updated": 24 * 60 + 5,
                                     "booked_until": None})
                self.next_appointment += 1
        return tokens, appointments

    # ---- LAB / PHARMACY counters ----
    def linked_tokens(self, day: date, opd_tokens: list) -> list:
        by_counter: dict[int, list] = {}
        for opd in opd_tokens:
            done = opd.completed
            if done is None:
                continue
            wants = []
            if self.rng.random() < opd.doctor["profile"]["lab"]:
                wants.append(("LAB", done + self.rng.uniform(0.5, 2)))
            if self.chance("pharmacy"):
                wants.append(("PHARMACY", done + self.rng.uniform(2, 4)))
            for kind, minute in wants:
                counter = self.h["counters"].get((opd.branch_id, kind))
                if counter is None:
                    continue
                tok = self.new_token(
                    day=day, queue_type=kind, service_point_id=counter, branch_id=opd.branch_id,
                    patient_id=opd.patient_id, visit_id=opd.visit_id, issued=round(minute, 2),
                    priority=max(opd.priority, 2 if opd.emergency_set is not None else 0),
                )
                tok.events.append((tok.issued, "ISSUED", opd.doctor["user_id"], f"Linked {kind} token"))
                by_counter.setdefault(counter, []).append(tok)
        out = []
        for counter, toks in by_counter.items():
            self.counter_day(counter, toks)
            out += toks
        return out

    def counter_day(self, counter: int, tokens: list) -> None:
        kind = tokens[0].queue_type
        staff = self.h["staff_of_point"].get(counter)
        tokens.sort(key=lambda t: (t.issued, t.seq))
        clock, nxt, waiting = COUNTER_OPENS, 0, []
        while True:
            while nxt < len(tokens) and tokens[nxt].issued <= clock:
                waiting.append(tokens[nxt])
                nxt += 1
            if not waiting:
                if nxt >= len(tokens):
                    break
                clock = max(clock, tokens[nxt].issued + self.rng.uniform(0.5, 1.5))
                continue
            waiting.sort(key=lambda t: (-t.priority, t.issued, t.seq))
            tok = waiting.pop(0)
            tok.change(clock, "CALLED", "CALLED", staff)
            if self.chance("counter_absent"):
                tok.change(clock + self.rng.uniform(1, 2), "SKIPPED", "SKIPPED", staff)
                clock = tok.changes[-1][0]
                continue
            started = clock + self.rng.uniform(0.25, 1)
            mean = COUNTER_SERVICE_MINUTES[kind]
            minutes = float(np.clip(self.rng.lognormal(math.log(mean) - 0.08, 0.4), 0.5, 30))
            tok.change(started, "IN_SERVICE", "STARTED", staff)
            tok.change(started + minutes, "COMPLETED", "COMPLETED", staff)
            clock = started + minutes + self.rng.uniform(0, 0.5)
        close_day(tokens, counter)


def close_day(tokens: list, point: int) -> None:
    """End-of-day job: tokens still waiting / skipped become NO_SHOW just after midnight."""
    for tok in tokens:
        if tok.final_status in ("WAITING", "CALLED", "SKIPPED"):
            tok.change(max(24 * 60 + 5, tok.changes[-1][0] + 1), "NO_SHOW", "NO_SHOW", None, "End-of-day closure")


def minutes_of(hhmm: str) -> int:
    h, m = hhmm.split(":")[:2]
    return int(h) * 60 + int(m)


# =============================================================================================
# 3. The 14 features at issue time (same rules as backend featureBuilder.computeFeatures)
# =============================================================================================


def compute_features(tok: Token, queue: list, dept_tokens: list, sessions: dict, appointments: list,
                     avg_consult: float, weekday: int) -> tuple[dict, float]:
    t = tok.issued
    existed = [q for q in queue if (q.issued, q.id) <= (t, tok.id)]
    my_priority = tok.priority_at(t)

    def ahead_of_me(q: Token) -> bool:
        return (-q.priority_at(t), q.issued, q.id) < (-my_priority, t, tok.id)

    waiting_ahead = [q for q in existed if q is not tok and q.status_at(t) == "WAITING" and ahead_of_me(q)]
    serving = sum(1 for q in existed if q.status_at(t) in ("CALLED", "IN_SERVICE"))
    patients_ahead = len(waiting_ahead) + serving
    priority_ahead = sum(1 for q in waiting_ahead if q.priority_at(t) > 0)

    done = [(q.completed - q.called) for q in existed if q.completed is not None and q.completed <= t]
    recent = sum(done) / len(done) if done else avg_consult

    events = sum(1 for q in existed for (m, e, _, _) in q.events if e in INTERRUPTION_EVENTS and t - 60 < m <= t)
    insertions = sum(1 for q in existed if q is not tok and q.priority_at(t) > 0 and t - 60 < q.issued <= t)

    started = any(q.called is not None and q.called <= t for q in existed)
    session = sessions.get(tok.doctor["id"]) if tok.doctor else None
    to_start = 0.0 if started or session is None else max(0.0, js_round(session[0] - t, 1))

    if tok.doctor:
        expected_turn = t + patients_ahead * avg_consult + to_start
        booked = [a["slot"] for a in appointments
                  if a["doctor_id"] == tok.doctor["id"] and (a["booked_until"] is None or t < a["booked_until"])]
        appointments_ahead = sum(1 for slot in booked if t <= slot < expected_turn)
        dept_waiting = sum(1 for q in dept_tokens if (q.issued, q.id) <= (t, tok.id) and q.status_at(t) == "WAITING")
        dept_sessions = [(d_id, s) for d_id, s in sessions.items() if s[2] == tok.doctor["department_id"]]
        on_duty = {d_id for d_id, s in dept_sessions if s[0] <= t < s[1]}
        active = len(on_duty) or max(1, len(dept_sessions))
        ids = (tok.doctor["id"], tok.doctor["department_id"], tok.branch_id)
    else:
        appointments_ahead = 0
        dept_waiting = sum(1 for q in existed if q.status_at(t) == "WAITING")
        active = 1
        ids = (0, 0, tok.branch_id)

    features = {
        "patients_ahead": patients_ahead,
        "priority_ahead": priority_ahead,
        "doctor_avg_consult": js_round(avg_consult, 2),
        "doctor_recent_consult": js_round(recent, 2),
        "interruptions_last_hour": events + insertions,
        "session_started": 1 if started else 0,
        "minutes_to_start": to_start,
        "hour_of_day": int(t // 60) % 24,
        "day_of_week": weekday,
        "appointments_ahead": appointments_ahead,
        "department_load": js_round(dept_waiting / max(1, active), 2),
        "doctor_id": ids[0],
        "department_id": ids[1],
        "branch_id": ids[2],
    }
    # What the system showed the patient: the Eq. 4.1 baseline, capped at session end + 60 min.
    minutes = max(0.0, baseline_minutes(features))
    if session and session[1] > t:
        minutes = min(minutes, session[1] - t + 60)
    return features, js_round(minutes, 1)


def js_round(value: float, decimals: int = 0) -> float:
    """Round half up, like JavaScript Math.round (Python's round() rounds half to even)."""
    f = 10 ** decimals
    return math.floor(value * f + 0.5) / f


# =============================================================================================
# 4. Run the whole simulation and save it
# =============================================================================================


def simulate(hospital: dict, days: int, today: date, rng: np.random.Generator) -> dict:
    sim = Simulator(hospital, rng)
    out = {"tokens": [], "appointments": [], "features": {}, "feedback": []}
    demo_day = today - timedelta(days=min(7, days))
    for back in range(days, 0, -1):
        day = today - timedelta(days=back)
        weekday = day.isoweekday()
        used: set = set()
        day_tokens, day_appointments, sessions = [], [], {}
        for doctor in hospital["doctors"]:
            for schedule in hospital["schedules"].get((doctor["id"], weekday), []):
                demo = hospital["demo_patient"] if day == demo_day and doctor is hospital["doctors"][0] else None
                toks, appts = sim.doctor_session(doctor, day, schedule, used, demo)
                sessions[doctor["id"]] = (minutes_of(schedule["start_time"]), minutes_of(schedule["end_time"]), doctor["department_id"])
                day_tokens += toks
                day_appointments += appts
        opd = list(day_tokens)
        day_tokens += sim.linked_tokens(day, opd)

        # ids and token numbers in issue order (like the live system)
        day_tokens.sort(key=lambda t: (t.issued, t.seq))
        numbers: dict[int, int] = {}
        for tok in day_tokens:
            tok.id = len(out["tokens"]) + 1
            numbers[tok.service_point_id] = numbers.get(tok.service_point_id, 0) + 1
            tok.number = numbers[tok.service_point_id]
            out["tokens"].append(tok)

        # features exactly as the system would have seen them at issue time
        queues: dict[tuple, list] = {}
        departments: dict[int, list] = {}
        for tok in day_tokens:
            queues.setdefault((tok.service_point_id, tok.doctor["id"] if tok.doctor else 0), []).append(tok)
            if tok.doctor:
                departments.setdefault(tok.doctor["department_id"], []).append(tok)
        counter_avg = {sp: (np.mean(v[-ROLLING_WINDOW:]) if v else DEFAULT_SERVICE_MINUTES[kind])
                       for (_, kind), sp in hospital["counters"].items()
                       for v in [sim.counter_durations.get(sp, [])]}
        for tok in day_tokens:
            queue = queues[(tok.service_point_id, tok.doctor["id"] if tok.doctor else 0)]
            avg = sim.believed_avg[tok.doctor["id"]] if tok.doctor else counter_avg[tok.service_point_id]
            dept = departments.get(tok.doctor["department_id"], []) if tok.doctor else []
            out["features"][tok.id] = compute_features(tok, queue, dept, sessions, day_appointments, avg, weekday)

        # night job: update each doctor's average consult time from the last 30 consultations
        for tok in sorted((t for t in day_tokens if t.completed is not None), key=lambda t: (t.completed, t.id)):
            duration = tok.completed - tok.called
            if tok.doctor:
                sim.consults[tok.doctor["id"]].append(duration)
            else:
                sim.counter_durations.setdefault(tok.service_point_id, []).append(duration)
        for doctor_id, durations in sim.consults.items():
            if durations:
                sim.believed_avg[doctor_id] = float(np.mean(durations[-ROLLING_WINDOW:]))

        for a in day_appointments:
            a["day"] = day
        out["appointments"] += day_appointments
        out["feedback"] += feedback_for(opd, rng)
    out["doctor_avg"] = sim.believed_avg
    return out


def feedback_for(opd_tokens: list, rng: np.random.Generator) -> list:
    """About 30 % of patients rate their visit; long waits get lower ratings."""
    rows = []
    for tok in opd_tokens:
        if tok.completed is None or rng.random() >= CHANCE["feedback"]:
            continue
        wait = tok.called - tok.issued
        if wait < 20:
            ratings, p = [5, 4, 3], [0.55, 0.35, 0.10]
        elif wait < 45:
            ratings, p = [5, 4, 3, 2], [0.30, 0.45, 0.20, 0.05]
        elif wait < 90:
            ratings, p = [5, 4, 3, 2, 1], [0.15, 0.35, 0.30, 0.15, 0.05]
        else:
            ratings, p = [4, 3, 2, 1], [0.20, 0.35, 0.30, 0.15]
        rating = int(rng.choice(ratings, p=p))
        comment = str(rng.choice(FEEDBACK_COMMENTS[rating])) if rng.random() < 0.45 else None
        rows.append({"token": tok, "rating": rating, "comment": comment, "after": rng.uniform(0.5, 30) * 60})
    return rows


class Clock:
    """Converts (day, minutes after midnight in hospital time) to the UTC datetimes MongoDB stores."""

    def __init__(self, tz: str) -> None:
        self.zone = ZoneInfo(tz)

    def utc(self, day: date, minute: float | None) -> datetime | None:
        if minute is None:
            return None
        local = datetime(day.year, day.month, day.day, tzinfo=self.zone) + timedelta(seconds=int(minute * 60))
        return local.astimezone(timezone.utc).replace(tzinfo=None)

    def local_text(self, day: date, minute: float | None) -> str:
        if minute is None:
            return ""
        local = datetime(day.year, day.month, day.day) + timedelta(seconds=int(minute * 60))
        return local.strftime("%Y-%m-%d %H:%M:%S")


def remove_old_history(db, today: date) -> None:
    """Delete synthetic tokens before today (and everything that belongs to them)."""
    old = db.tokens.find({"is_synthetic": True, "token_date": {"$lt": today.isoformat()}}, {"_id": 1, "visit_id": 1, "appointment_id": 1})
    token_ids, visit_ids, appointment_ids = [], set(), set()
    for t in old:
        token_ids.append(t["_id"])
        visit_ids.add(t["visit_id"])
        if t.get("appointment_id"):
            appointment_ids.add(t["appointment_id"])
    still_used = set(db.tokens.distinct("visit_id", {"visit_id": {"$in": list(visit_ids)}, "_id": {"$nin": token_ids}}))
    visit_ids -= still_used
    synthetic_patients = db.users.distinct("_id", {"role": "PATIENT", "email": None})
    for chunk in app_db.chunked(token_ids, 20000):
        db.queue_events.delete_many({"token_id": {"$in": chunk}})
        db.wait_predictions.delete_many({"token_id": {"$in": chunk}})
        db.notifications.delete_many({"token_id": {"$in": chunk}})
        db.tokens.delete_many({"_id": {"$in": chunk}})
    for chunk in app_db.chunked(list(visit_ids), 20000):
        db.feedback.delete_many({"visit_id": {"$in": chunk}})
        db.visits.delete_many({"_id": {"$in": chunk}})
    start_of_today = Clock(settings.hospital_tz).utc(today, 0)
    db.appointments.delete_many({"$or": [
        {"_id": {"$in": list(appointment_ids)}},
        {"slot_start": {"$lt": start_of_today}, "patient_id": {"$in": synthetic_patients}},
    ]})
    print(f"Removed old synthetic history: {len(token_ids)} tokens, {len(visit_ids)} visits.")


def save(db, data: dict, today: date) -> None:
    clock = Clock(settings.hospital_tz)

    def first_id(collection: str) -> int:
        top = db[collection].find_one({}, {"_id": 1}, sort=[("_id", -1)])
        return (int(top["_id"]) if top else 0) + 1

    # Real tokens made through the app may already use some numbers on these days: continue after them.
    taken = {}
    for row in db.tokens.aggregate([
        {"$match": {"token_date": {"$in": sorted({t.day.isoformat() for t in data["tokens"]})}}},
        {"$group": {"_id": {"sp": "$service_point_id", "day": "$token_date"}, "n": {"$max": "$token_number"}}},
    ]):
        taken[(row["_id"]["sp"], row["_id"]["day"])] = row["n"]
    token_base = first_id("tokens") - 1
    visit_base = first_id("visits") - 1
    appt_base = first_id("appointments") - 1
    tokens, events, predictions, visits = [], [], [], {}
    for tok in data["tokens"]:
        tid = token_base + tok.id
        priority = 2 if tok.emergency_set is not None else tok.priority
        tokens.append({
            "_id": tid, "visit_id": visit_base + tok.visit_id, "service_point_id": tok.service_point_id,
            "doctor_id": tok.doctor["id"] if tok.doctor else None,
            "appointment_id": appt_base + tok.appointment["id"] if tok.appointment else None,
            "token_number": tok.number + taken.get((tok.service_point_id, tok.day.isoformat()), 0), "token_date": tok.day.isoformat(), "queue_type": tok.queue_type,
            "priority_level": priority, "status": tok.final_status,
            "issued_at": clock.utc(tok.day, tok.issued), "called_at": clock.utc(tok.day, tok.called),
            "completed_at": clock.utc(tok.day, tok.completed), "is_synthetic": True,
        })
        visits.setdefault(tok.visit_id, {"_id": visit_base + tok.visit_id, "patient_id": tok.patient_id,
                                         "branch_id": tok.branch_id, "visit_date": tok.day.isoformat(), "status": "CLOSED"})
        for minute, event, by, note in sorted(tok.events, key=lambda e: e[0]):
            events.append({"token_id": tid, "event_type": event, "performed_by": by,
                           "from_point_id": None if event == "ISSUED" and tok.queue_type != "OPD" else tok.service_point_id,
                           "to_point_id": tok.service_point_id if event == "ISSUED" and tok.queue_type != "OPD" else None,
                           "note": note, "event_time": clock.utc(tok.day, minute)})
        features, minutes = data["features"][tok.id]
        predictions.append({"token_id": tid, "predicted_minutes": minutes, "model_version": "baseline",
                            "features": features, "baseline_reason": None, "created_at": clock.utc(tok.day, tok.issued)})

    events.sort(key=lambda e: (e["event_time"], e["token_id"]))
    for i, e in enumerate(events, start=first_id("queue_events")):
        e["_id"] = i
    for i, p in enumerate(predictions, start=first_id("wait_predictions")):
        p["_id"] = i
    appointments = [{
        "_id": appt_base + a["id"], "patient_id": a["patient_id"], "doctor_id": a["doctor_id"],
        "slot_start": clock.utc(a["day"], a["slot"]), "status": a["status"],
        "updated_at": clock.utc(a["day"], a["updated"]), "reminder_sent_at": None,
    } for a in data["appointments"]]
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    feedback = []
    for i, f in enumerate(data["feedback"], start=first_id("feedback")):
        tok = f["token"]
        created = min(clock.utc(tok.day, tok.completed + f["after"]), now_utc - timedelta(minutes=1))
        feedback.append({"_id": i, "visit_id": visit_base + tok.visit_id, "rating": f["rating"],
                         "comment": f["comment"], "created_at": created})

    for name, rows in [("visits", list(visits.values())), ("appointments", appointments), ("tokens", tokens),
                       ("queue_events", events), ("wait_predictions", predictions), ("feedback", feedback)]:
        for chunk in app_db.chunked(rows, 5000):
            db[name].insert_many(chunk, ordered=False)
        # keep the backend's id counters ahead of the new ids
        top = db[name].find_one({}, {"_id": 1}, sort=[("_id", -1)])
        if top:
            db.counters.update_one({"_id": name}, {"$max": {"seq": int(top["_id"])}}, upsert=True)
    for doctor_id, avg in data["doctor_avg"].items():
        db.doctors.update_one({"_id": doctor_id}, {"$set": {"avg_consult_minutes": round(avg, 2)}})
    print(f"Saved {len(tokens)} tokens, {len(visits)} visits, {len(events)} queue events, "
          f"{len(appointments)} appointments and {len(feedback)} feedback ratings.")


def export_csv(hospital: dict, data: dict) -> pd.DataFrame:
    """One row per token: who / where / when, the 14 features, the Eq. 4.1 estimate and the real wait."""
    clock = Clock(settings.hospital_tz)
    names = {d["id"]: d for d in hospital["doctors"]}
    rows = []
    for tok in data["tokens"]:
        features, estimate = data["features"][tok.id]
        doctor = names.get(tok.doctor["id"]) if tok.doctor else None
        rows.append({
            "token_id": tok.id, "date": tok.day.isoformat(), "branch": hospital["branches"].get(tok.branch_id, tok.branch_id),
            "department": doctor["department"] if doctor else tok.queue_type, "doctor": doctor["name"] if doctor else "",
            "queue_type": tok.queue_type, "priority_level": 2 if tok.emergency_set is not None else tok.priority,
            "status": tok.final_status, "issued_at": clock.local_text(tok.day, tok.issued),
            "called_at": clock.local_text(tok.day, tok.called), **{k: features[k] for k in FEATURES},
            "baseline_estimate_min": estimate,
            "actual_wait_min": round(tok.called - tok.issued, 1) if tok.called is not None else None,
        })
    frame = pd.DataFrame(rows)
    CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(CSV_PATH, index=False)
    return frame


def summary(frame: pd.DataFrame) -> None:
    opd = frame[frame["queue_type"] == "OPD"]
    called = opd.dropna(subset=["actual_wait_min"])
    error = (called["baseline_estimate_min"] - called["actual_wait_min"]).abs()
    print(f"CSV: {CSV_PATH}  ({len(frame)} rows, {len(called)} OPD rows with a real wait)")
    print(f"OPD tokens per day: {len(opd) / max(1, opd['date'].nunique()):.0f}   "
          f"average wait: {called['actual_wait_min'].mean():.1f} min   "
          f"median: {called['actual_wait_min'].median():.1f} min   90th percentile: {called['actual_wait_min'].quantile(0.9):.1f} min")
    print(f"Eq. 4.1 baseline error (MAE) on OPD: {error.mean():.1f} min  <- the Random Forest has to beat this")
    by_day = called.groupby(pd.to_datetime(called["date"]).dt.dayofweek + 1)["actual_wait_min"].mean()
    names = {1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun"}
    print("Average OPD wait by weekday (min): " + ", ".join(f"{names[d]} {v:.0f}" for d, v in by_day.items()))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a realistic dummy OPD dataset")
    parser.add_argument("--days", type=int, default=90, help="days of history before today (default 90)")
    parser.add_argument("--random-seed", type=int, default=2026, help="same seed = same dataset")
    parser.add_argument("--csv-only", action="store_true", help="only write the CSV, do not change the database")
    args = parser.parse_args(argv)

    db = app_db.get_db()
    today = datetime.now(ZoneInfo(settings.hospital_tz)).date()
    hospital = load_hospital(db)
    print(f"Hospital: {len(hospital['branches'])} branches, {len(hospital['doctors'])} doctors, "
          f"{len(hospital['normal_patients']) + len(hospital['priority_patients'])} patients. "
          f"Simulating {args.days} days before {today} ...")
    data = simulate(hospital, args.days, today, np.random.default_rng(args.random_seed))
    frame = export_csv(hospital, data)
    if not args.csv_only:
        remove_old_history(db, today)
        save(db, data, today)
    summary(frame)
    print("Next: python scripts/train_cli.py   (train the model)   and   python scripts/train_cli.py forecast")
    return 0


if __name__ == "__main__":
    sys.exit(main())
