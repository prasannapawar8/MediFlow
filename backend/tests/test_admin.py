from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.db import seed
from app.main import create_app
from app.services import admin_service
from tests.conftest import RegisterFn

CSRF = {"X-Requested-With": "MediFlow"}


def test_backup_is_a_valid_sqlite_file(
    client: TestClient, register: RegisterFn, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    register()
    created: list[Path] = []
    original = admin_service.create_backup

    def tracking(conn: sqlite3.Connection) -> Path:
        created.append(original(conn))
        return created[-1]

    monkeypatch.setattr(admin_service, "create_backup", tracking)
    response = client.get("/api/admin/backup")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/octet-stream"
    assert re.fullmatch(
        r'attachment; filename="mediflow-backup-\d{8}-\d{4}\.db"',
        response.headers["content-disposition"],
    )

    copy = tmp_path / "restored.db"
    copy.write_bytes(response.content)
    conn = sqlite3.connect(copy)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert conn.execute("SELECT name FROM patients").fetchone()[0] == "Riya Sharma"
        assert conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 1
        assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "delete"
    finally:
        conn.close()

    assert created and not created[0].exists()  # temp file deleted after streaming
    entry = client.get("/api/activity").json()[0]
    assert (entry["type"], entry["actor"]) == ("backup_downloaded", "Test Admin")


def test_settings_update(client: TestClient, anon_client: TestClient) -> None:
    response = client.put("/api/admin/settings", json={"hospital_name": "  Sai Hospital "})
    assert response.status_code == 200
    body = response.json()
    assert body["hospital_name"] == "Sai Hospital"
    assert body["allow_signup"] is True
    assert body["payments"]["upi_payee"] == "Sai Hospital"

    assert anon_client.get("/api/config").json()["hospital_name"] == "Sai Hospital"
    assert anon_client.get("/api/display").json()["hospital_name"] == "Sai Hospital"

    off = client.put("/api/admin/settings", json={"allow_signup": False}).json()
    assert (off["hospital_name"], off["allow_signup"]) == ("Sai Hospital", False)
    assert anon_client.get("/api/config").json()["allow_signup"] is False

    messages = [e["message"] for e in client.get("/api/activity").json()
                if e["type"] == "settings_changed"]
    assert messages == ["Settings changed: staff sign-up turned off",
                        "Settings changed: hospital name set to Sai Hospital"]
    assert client.put("/api/admin/settings", json={"allow_signup": False}).status_code == 200
    assert len([e for e in client.get("/api/activity").json()
                if e["type"] == "settings_changed"]) == 2  # unchanged values are not logged


def test_settings_validation(client: TestClient) -> None:
    assert client.put("/api/admin/settings", json={"hospital_name": "X"}).status_code == 422
    assert client.put("/api/admin/settings", json={"allow_signup": "maybe"}).status_code == 422
    assert client.put("/api/admin/settings", json={}).status_code == 200


def test_settings_survive_restart(client: TestClient, settings: Settings) -> None:
    client.put("/api/admin/settings", json={"hospital_name": "Sai Hospital"})
    with TestClient(create_app(settings.model_copy(update={"hospital_name": "Env Name"}))) as c:
        assert c.get("/api/config").json()["hospital_name"] == "Sai Hospital"


def test_config_defaults(anon_client: TestClient) -> None:
    body = anon_client.get("/api/config").json()
    assert body == {
        "hospital_name": "MediFlow Hospital",
        "version": "4.0.0",
        "environment": "development",
        "demo_mode": False,
        "demo_accounts": [],
        "allow_signup": True,
        "needs_setup": True,
        "payments": {"counter_methods": ["cash", "upi", "card"], "upi_id": None,
                     "upi_payee": "MediFlow Hospital", "online": False, "razorpay_key_id": None},
    }


def test_config_payments(settings: Settings) -> None:
    configured = settings.model_copy(update={
        "hospital_name": "Sai Hospital", "upi_id": "sai.hospital@okaxis",
        "razorpay_key_id": "rzp_test_abc", "razorpay_key_secret": "very-secret",
    })
    with TestClient(create_app(configured)) as c:
        response = c.get("/api/config")
        payments = response.json()["payments"]
        assert payments == {"counter_methods": ["cash", "upi", "card"],
                            "upi_id": "sai.hospital@okaxis", "upi_payee": "Sai Hospital",
                            "online": True, "razorpay_key_id": "rzp_test_abc"}
        assert "very-secret" not in response.text


def test_demo_mode(settings: Settings) -> None:
    demo = settings.model_copy(update={"demo_mode": True})
    with TestClient(create_app(demo), headers=CSRF) as c:
        config = c.get("/api/config").json()
        assert config["demo_mode"] is True
        assert config["needs_setup"] is False
        assert config["demo_accounts"] == [
            {"username": "admin", "password": "Admin@123", "role": "admin"},
            {"username": "reception", "password": "Reception@123", "role": "reception"},
            {"username": "doctor", "password": "Doctor@123", "role": "doctor"},
        ]
        doctor = c.post("/api/auth/login", json={"username": "doctor", "password": "Doctor@123"})
        assert doctor.json()["user"]["department"] == "Cardiology"
        assert len(c.get("/api/patients").json()) > 0
        users = c.post("/api/auth/login", json={"username": "admin", "password": "Admin@123"})
        assert users.status_code == 200
        users = c.get("/api/users").json()
        assert len(users) == 11  # 3 demo logins + 8 demo staff
        assert {u["status"] for u in users} == {"active", "pending", "disabled"}


def test_seed_cli_creates_demo_accounts(settings: Settings,
                                        monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(seed, "get_settings", lambda: settings)
    assert seed.main(["--demo"]) == 0
    conn = sqlite3.connect(settings.db_path)
    try:
        rows = conn.execute("SELECT username, role, department FROM users ORDER BY id").fetchall()
    finally:
        conn.close()
    assert rows[:3] == [("admin", "admin", None), ("reception", "reception", None),
                        ("doctor", "doctor", "Cardiology")]
    assert len(rows) == 11


def test_admin_routes_are_admin_only(reception_client: TestClient,
                                     doctor_client: TestClient) -> None:
    for c in (reception_client, doctor_client):
        assert c.get("/api/admin/backup").status_code == 403
        assert c.put("/api/admin/settings", json={"allow_signup": False}).status_code == 403
