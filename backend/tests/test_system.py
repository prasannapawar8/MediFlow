from __future__ import annotations

import re
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.constants import APP_VERSION, DEPARTMENTS
from app.main import create_app
from tests.conftest import RegisterFn, sign_in

ISO_SECONDS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$")


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["version"] == APP_VERSION
    assert body["model_loaded"] is True
    assert ISO_SECONDS.match(body["server_time"])


def test_health_without_model(no_model_client: TestClient) -> None:
    assert no_model_client.get("/api/health").json()["model_loaded"] is False


def test_departments(client: TestClient) -> None:
    response = client.get("/api/departments")
    assert response.status_code == 200
    body = response.json()
    assert [d["name"] for d in body] == [d.name for d in DEPARTMENTS]
    cardiology = body[1]
    assert cardiology["consultation_fee"] == 600
    assert cardiology["appointment_fee"] == 1200
    assert cardiology["avg_service_time"] == 20
    assert cardiology["doctors_total"] == 2
    assert cardiology["doctors_available"] == 2
    assert cardiology["waiting"] == 0
    assert cardiology["estimated_wait_new_min"] >= 0


def test_departments_count_waiting(client: TestClient, register: RegisterFn) -> None:
    register()
    register()
    cardiology = next(d for d in client.get("/api/departments").json() if d["name"] == "Cardiology")
    assert cardiology["waiting"] == 2


def test_stats_empty(client: TestClient) -> None:
    body = client.get("/api/stats").json()
    assert body["waiting"] == 0
    assert body["registered_today"] == 0
    assert body["revenue_today"] == 0
    assert body["avg_wait_today_min"] is None
    assert body["doctors_total"] == 9
    assert body["doctors_available"] == 9
    assert len(body["by_department"]) == len(DEPARTMENTS)
    assert [h["hour"] for h in body["hourly_registrations"]] == list(range(8, 21))


def test_stats(client: TestClient, register: RegisterFn, db: sqlite3.Connection) -> None:
    first = register()
    register(department="ENT")
    register(department="ENT", payment=None)
    client.post("/api/queue/Cardiology/call-next")
    client.post(f"/api/patients/{first['token']}/start")

    called_at = datetime.fromisoformat(
        db.execute("SELECT called_at FROM patients WHERE id = ?", (first["id"],)).fetchone()[0]
    )
    registered_at = (called_at - timedelta(minutes=10)).isoformat(timespec="seconds")
    db.execute("UPDATE patients SET registered_at = ? WHERE id = ?", (registered_at, first["id"]))

    body = client.get("/api/stats").json()
    assert body["waiting"] == 2
    assert body["called"] == 0
    assert body["in_consultation"] == 1
    assert body["revenue_today"] == 1050
    assert body["avg_wait_today_min"] == 10.0
    ent = next(d for d in body["by_department"] if d["department"] == "ENT")
    assert ent == {"department": "ENT", "waiting": 2, "in_consultation": 0}


def test_activity_log(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    client.post("/api/queue/Cardiology/call-next")
    client.post(f"/api/patients/{patient['token']}/start")
    client.post(f"/api/patients/{patient['token']}/complete")

    entries = client.get("/api/activity").json()
    assert [e["type"] for e in entries] == [
        "consultation_completed", "consultation_started", "patient_called", "patient_registered",
    ]
    assert entries[-1]["token"] == patient["token"]
    assert entries[-1]["message"] == "T001 Riya Sharma registered — Cardiology"
    assert ISO_SECONDS.match(entries[0]["created_at"])
    assert len(client.get("/api/activity", params={"limit": 2}).json()) == 2


def test_activity_limit_validation(client: TestClient) -> None:
    assert client.get("/api/activity", params={"limit": 0}).status_code == 422
    assert client.get("/api/activity", params={"limit": 101}).status_code == 422


def test_model_info(client: TestClient) -> None:
    body = client.get("/api/model/info").json()
    assert body["loaded"] is True
    assert body["model"] == "RandomForestRegressor"
    assert body["n_estimators"] == 10
    assert body["metrics"]["r2"] == 0.9
    assert len(body["feature_importance"]) == 4
    assert body["feature_ranges"]["queue_size"] == {"min": 0, "max": 40}
    assert body["live"] == {"samples": 0, "mae_min": None, "window_days": 30}


def test_model_info_not_loaded(no_model_client: TestClient) -> None:
    body = no_model_client.get("/api/model/info").json()
    assert body["loaded"] is False
    assert body["model"] is None
    assert body["metrics"] is None
    assert body["live"]["samples"] == 0


def test_model_info_live_accuracy(
    client: TestClient, register: RegisterFn, db: sqlite3.Connection
) -> None:
    """Ticket estimate vs real wait, for patients called in the last 30 days."""
    for _ in range(4):
        register()
    for _ in range(3):
        client.post("/api/queue/Cardiology/call-next")

    def backdate(patient_id: int, estimate: float, waited_min: int, days_ago: int = 0) -> None:
        called = datetime.now().replace(microsecond=0) - timedelta(days=days_ago)
        db.execute(
            "UPDATE patients SET estimate_at_registration_min = ?, registered_at = ?, "
            "called_at = ? WHERE id = ?",
            (estimate, (called - timedelta(minutes=waited_min)).isoformat(),
             called.isoformat(), patient_id),
        )

    backdate(1, estimate=30.0, waited_min=20)  # error 10
    backdate(2, estimate=10.0, waited_min=15)  # error 5
    backdate(3, estimate=50.0, waited_min=10, days_ago=31)  # outside the window
    # Patient 4 is still waiting: no actual wait yet.

    assert client.get("/api/model/info").json()["live"] == {
        "samples": 2, "mae_min": 7.5, "window_days": 30,
    }


def test_cors_allows_configured_origin(client: TestClient) -> None:
    response = client.get("/api/health", headers={"Origin": "http://localhost:5500"})
    assert response.headers["access-control-allow-origin"] == "http://localhost:5500"
    response = client.get("/api/health", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in response.headers


def test_frontend_mounted_when_present(settings: Settings, tmp_path: Path) -> None:
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<!DOCTYPE html><title>MediFlow</title>", encoding="utf-8")
    with TestClient(create_app(settings.model_copy(update={"frontend_dir": frontend}))) as c:
        assert "MediFlow" in c.get("/").text
        assert c.get("/api/health").status_code == 200


def test_old_schema_is_migrated(settings: Settings) -> None:
    settings.db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(settings.db_path)
    conn.executescript("""
        CREATE TABLE patients (
            id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT, name TEXT, age INTEGER,
            gender TEXT, mobile TEXT, place TEXT, department TEXT, status TEXT,
            registered_at TEXT, payment_id TEXT, amount_paid INTEGER
        );
        CREATE TABLE doctors (
            id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, department TEXT, available INTEGER
        );
        INSERT INTO patients (token, name, age, gender, mobile, place, department, status,
                              registered_at, payment_id, amount_paid)
        VALUES ('T001', 'Old Patient', 40, 'Male', '9822012345', 'Pune', 'Cardiology',
                'Waiting', '2026-12-02T10:00:00', NULL, 600);
        INSERT INTO doctors (name, department, available) VALUES ('Dr. Old', 'Cardiology', 1);
    """)
    conn.commit()
    conn.close()

    with TestClient(create_app(settings)) as c:
        sign_in(c, settings.db_path)
        old = c.get("/api/patients/T001").json()
        assert old["priority"] == "Normal"
        assert old["called_at"] is None
        assert old["queue_position"] == 1

        new = c.post("/api/patients/register", json={
            "name": "New Patient", "age": 30, "gender": "Female", "mobile": "9876543210",
            "place": "Pune", "department": "Cardiology", "priority": "Emergency",
        })
        assert new.status_code == 201
        assert new.json()["token"] == "T002"

        called = c.post("/api/queue/Cardiology/call-next").json()
        assert called["token"] == "T002"
        assert c.get("/api/doctors").json()[0]["qualification"] == ""
        assert c.get("/api/activity").json()[0]["type"] == "patient_called"
