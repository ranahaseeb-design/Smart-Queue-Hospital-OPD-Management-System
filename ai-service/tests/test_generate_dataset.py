"""The dummy dataset generator (scripts/generate_dataset.py) writes data the backend and training can use."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pandas as pd

from app.features import FEATURES
from app.training import load_training_data
from tests.conftest import new_database

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "generate_dataset.py"


def load_script():
    spec = importlib.util.spec_from_file_location("generate_dataset", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclasses look the module up while it loads
    spec.loader.exec_module(module)
    return module


def small_hospital(db) -> None:
    """One branch, two General Medicine doctors (morning and evening), a lab and a pharmacy."""
    db.branches.insert_one({"_id": 1, "name": "Model Town"})
    db.departments.insert_one({"_id": 1, "branch_id": 1, "specialty": "General Medicine", "name": "General Medicine OPD", "is_active": True})
    db.service_points.insert_many([
        {"_id": 1, "branch_id": 1, "type": "OPD", "name": "Room 1", "is_active": True},
        {"_id": 2, "branch_id": 1, "type": "OPD", "name": "Room 2", "is_active": True},
        {"_id": 3, "branch_id": 1, "type": "LAB", "name": "Lab Counter", "is_active": True},
        {"_id": 4, "branch_id": 1, "type": "PHARMACY", "name": "Pharmacy Counter", "is_active": True},
    ])
    users = [
        {"_id": 1, "full_name": "Dr. One", "role": "STAFF", "email": "doctor1@opd.test"},
        {"_id": 2, "full_name": "Dr. Two", "role": "STAFF", "email": "doctor2@opd.test"},
        {"_id": 3, "full_name": "Lab Staff", "role": "STAFF", "email": "lab1@opd.test"},
        {"_id": 4, "full_name": "Ali Khan", "role": "PATIENT", "email": "patient@opd.test", "priority_category": "NONE"},
    ]
    for i in range(10, 90):
        category = "ELDERLY" if i % 8 == 0 else "NONE"
        users.append({"_id": i, "full_name": f"Patient {i}", "role": "PATIENT", "email": None, "priority_category": category})
    db.users.insert_many(users)
    db.doctors.insert_many([
        {"_id": 1, "user_id": 1, "department_id": 1, "avg_consult_minutes": 10, "is_active": True},
        {"_id": 2, "user_id": 2, "department_id": 1, "avg_consult_minutes": 10, "is_active": True},
    ])
    schedules = []
    for day in range(1, 8):
        schedules.append({"_id": day, "doctor_id": 1, "service_point_id": 1, "day_of_week": day,
                          "start_time": "08:00:00", "end_time": "14:00:00", "max_patients": 40})
        schedules.append({"_id": 10 + day, "doctor_id": 2, "service_point_id": 2, "day_of_week": day,
                          "start_time": "14:00:00", "end_time": "22:00:00", "max_patients": 40})
    db.doctor_schedules.insert_many(schedules)
    db.staff_assignments.insert_many([{"_id": 1, "user_id": 1, "service_point_id": 1},
                                      {"_id": 2, "user_id": 3, "service_point_id": 3}])


def test_generated_history_is_consistent_and_trainable(tmp_path, monkeypatch):
    db = new_database()
    small_hospital(db)
    script = load_script()
    monkeypatch.setattr(script, "CSV_PATH", tmp_path / "dataset.csv")

    assert script.main(["--days", "6", "--random-seed", "3"]) == 0

    tokens = list(db.tokens.find({}))
    assert tokens and all(t["is_synthetic"] for t in tokens)
    assert {t["status"] for t in tokens} <= {"COMPLETED", "CANCELLED", "NO_SHOW"}  # past days are closed
    numbers = [(t["service_point_id"], t["token_date"], t["token_number"]) for t in tokens]
    assert len(numbers) == len(set(numbers))  # unique token number per room and day
    assert all(t["called_at"] is None or t["called_at"] >= t["issued_at"] for t in tokens)

    # One prediction per token with exactly the 14 features of Section 4.1.2.
    predictions = {p["token_id"]: p for p in db.wait_predictions.find({})}
    assert set(predictions) == {t["_id"] for t in tokens}
    assert all(list(p["features"]) == FEATURES for p in predictions.values())

    # The first patient of a doctor's day has nobody ahead and the session has not started yet.
    first = {}
    for t in sorted((t for t in tokens if t["queue_type"] == "OPD"), key=lambda t: (t["issued_at"], t["_id"])):
        first.setdefault((t["doctor_id"], t["token_date"]), t)
    for t in first.values():
        features = predictions[t["_id"]]["features"]
        assert features["patients_ahead"] == 0
        assert features["session_started"] == 0

    # Every token has its ISSUED event, visits and linked lab / pharmacy tokens exist.
    issued = {e["token_id"] for e in db.queue_events.find({"event_type": "ISSUED"})}
    assert issued == {t["_id"] for t in tokens}
    assert db.visits.count_documents({}) == sum(1 for t in tokens if t["queue_type"] == "OPD")
    assert {"LAB", "PHARMACY"} <= {t["queue_type"] for t in tokens}

    # Training sees one labelled row per called token.
    called = sum(1 for t in tokens if t["called_at"] is not None)
    assert len(load_training_data()) == called

    # The CSV has the features and the real wait.
    frame = pd.read_csv(tmp_path / "dataset.csv")
    assert len(frame) == len(tokens)
    assert set(FEATURES) | {"actual_wait_min", "baseline_estimate_min"} <= set(frame.columns)

    # Running it again replaces the synthetic history instead of adding to it.
    assert script.main(["--days", "6", "--random-seed", "3"]) == 0
    assert db.tokens.count_documents({}) == len(tokens)


def test_js_round_matches_javascript():
    script = load_script()
    assert script.js_round(2.5) == 3  # Python's round(2.5) would give 2
    assert script.js_round(12.345, 1) == 12.3
