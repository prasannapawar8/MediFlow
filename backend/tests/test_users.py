from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.constants import Role, UserStatus
from app.core.errors import BusinessRuleError
from app.db.connection import connect
from app.schemas.user import UserUpdate
from app.services import user_service
from tests.conftest import TEST_PASSWORD, add_user

CSRF = {"X-Requested-With": "MediFlow"}


def new_user(**overrides: Any) -> dict[str, Any]:
    payload = {"full_name": "Ravi Kumar", "username": "ravi", "password": "Temp1234",
               "role": "reception", "department": None}
    payload.update(overrides)
    return payload


@contextmanager
def signed_in(app: FastAPI, username: str, password: str = TEST_PASSWORD) -> Iterator[TestClient]:
    """A client signed in through the real login endpoint."""
    with TestClient(app, headers=CSRF) as c:
        response = c.post("/api/auth/login", json={"username": username, "password": password})
        assert response.status_code == 200, response.text
        yield c


def test_create_user(client: TestClient) -> None:
    response = client.post("/api/users", json=new_user(username="Ravi"))
    assert response.status_code == 201, response.text
    user = response.json()
    assert user["username"] == "ravi"
    assert user["status"] == "active"
    assert user["must_change_password"] is True
    assert user["department"] is None
    assert user["last_login_at"] is None

    entry = client.get("/api/activity").json()[0]
    assert entry["type"] == "user_created"
    assert entry["actor"] == "Test Admin"


def test_create_user_rules(client: TestClient) -> None:
    assert client.post("/api/users", json=new_user()).status_code == 201
    taken = client.post("/api/users", json=new_user(username="RAVI"))
    assert taken.status_code == 409
    assert client.post("/api/users", json=new_user(username="x")).status_code == 422
    assert client.post("/api/users", json=new_user(username="dee", password="weak")).status_code == 422
    assert client.post("/api/users", json=new_user(username="drx", role="doctor")).status_code == 400
    assert client.post("/api/users", json=new_user(username="sup", role="superuser")).status_code == 422

    doctor = client.post("/api/users", json=new_user(username="meera", role="doctor",
                                                       department="ent"))
    assert doctor.status_code == 201
    assert doctor.json()["department"] == "ENT"
    admin = client.post("/api/users", json=new_user(username="chief", role="admin"))
    assert admin.status_code == 201
    assert admin.json()["role"] == "admin"


def test_list_users_pending_first(client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "zara", Role.RECEPTION, "Zara Khan", status=UserStatus.PENDING)
    add_user(settings.db_path, "bina", Role.RECEPTION, "Bina Rao", status=UserStatus.DISABLED)
    add_user(settings.db_path, "amit", Role.DOCTOR, "amit Shah", department="ENT")

    users = client.get("/api/users").json()
    assert [u["username"] for u in users] == ["zara", "amit", "bina", "admin"]
    pending = client.get("/api/users", params={"status": "pending"}).json()
    assert [u["username"] for u in pending] == ["zara"]
    assert client.get("/api/users", params={"status": "sleeping"}).status_code == 422


def test_approve_pending_signup(client: TestClient, app: FastAPI) -> None:
    signup = client.post("/api/auth/signup", json={
        "full_name": "Asha Patil", "username": "asha", "password": "Desk2026x",
        "role": "doctor", "department": "Cardiology",
    }).json()["user"]

    response = client.patch(f"/api/users/{signup['id']}", json={"status": "active"})
    assert response.status_code == 200
    assert response.json()["status"] == "active"
    entry = client.get("/api/activity").json()[0]
    assert entry["type"] == "user_updated"
    assert entry["message"] == "Asha Patil: approved"
    assert entry["actor"] == "Test Admin"

    with signed_in(app, "asha", "Desk2026x") as asha:
        assert asha.get("/api/auth/me").json()["user"]["department"] == "Cardiology"


def test_disable_revokes_sessions(client: TestClient, app: FastAPI, settings: Settings) -> None:
    user_id = add_user(settings.db_path, "asha", Role.RECEPTION, "Asha Patil")
    with signed_in(app, "asha") as asha:
        assert asha.get("/api/auth/me").status_code == 200
        response = client.patch(f"/api/users/{user_id}", json={"status": "disabled"})
        assert response.json()["status"] == "disabled"
        assert asha.get("/api/auth/me").status_code == 401
        relogin = asha.post("/api/auth/login",
                            json={"username": "asha", "password": TEST_PASSWORD})
        assert relogin.status_code == 403

    client.patch(f"/api/users/{user_id}", json={"status": "active"})
    assert client.get("/api/activity").json()[0]["message"] == "Asha Patil: re-enabled"


def test_admin_password_reset(client: TestClient, app: FastAPI, settings: Settings) -> None:
    user_id = add_user(settings.db_path, "asha", Role.RECEPTION, "Asha Patil")
    with signed_in(app, "asha") as asha:
        response = client.patch(f"/api/users/{user_id}", json={"password": "Reset9876"})
        assert response.status_code == 200
        assert response.json()["must_change_password"] is True
        assert asha.get("/api/auth/me").status_code == 401

    with signed_in(app, "asha", "Reset9876") as fresh:
        assert fresh.get("/api/auth/me").json()["user"]["must_change_password"] is True
    assert "password reset" in client.get("/api/activity").json()[0]["message"]


def test_role_and_department_changes(client: TestClient, settings: Settings) -> None:
    user_id = add_user(settings.db_path, "asha", Role.RECEPTION, "Asha Patil")
    assert client.patch(f"/api/users/{user_id}", json={"role": "doctor"}).status_code == 400
    doctor = client.patch(f"/api/users/{user_id}",
                          json={"role": "doctor", "department": "Neurology"}).json()
    assert (doctor["role"], doctor["department"]) == ("doctor", "Neurology")
    moved = client.patch(f"/api/users/{user_id}", json={"department": "ENT"}).json()
    assert moved["department"] == "ENT"
    back = client.patch(f"/api/users/{user_id}", json={"role": "reception"}).json()
    assert (back["role"], back["department"]) == ("reception", None)
    renamed = client.patch(f"/api/users/{user_id}", json={"full_name": "Asha P. Patil"}).json()
    assert renamed["full_name"] == "Asha P. Patil"


def test_noop_patch_is_not_logged(client: TestClient, settings: Settings) -> None:
    user_id = add_user(settings.db_path, "asha", Role.RECEPTION, "Asha Patil")
    before = len(client.get("/api/activity").json())
    assert client.patch(f"/api/users/{user_id}", json={}).status_code == 200
    assert client.patch(f"/api/users/{user_id}", json={"role": "reception"}).status_code == 200
    assert len(client.get("/api/activity").json()) == before


def test_unknown_user(client: TestClient) -> None:
    response = client.patch("/api/users/999", json={"status": "active"})
    assert response.status_code == 404


@pytest.mark.parametrize("change", [{"role": "reception"}, {"status": "disabled"},
                                    {"status": "pending"}])
def test_cannot_remove_own_admin_access(client: TestClient, change: dict[str, str]) -> None:
    me = client.get("/api/auth/me").json()["user"]
    client.post("/api/users", json=new_user(username="chief", role="admin"))  # not the last admin
    response = client.patch(f"/api/users/{me['id']}", json=change)
    assert response.status_code == 400
    assert response.json()["detail"] == "You cannot remove your own admin access"


def test_admin_may_edit_own_name(client: TestClient) -> None:
    me = client.get("/api/auth/me").json()["user"]
    response = client.patch(f"/api/users/{me['id']}", json={"full_name": "Head Admin",
                                                             "role": "admin"})
    assert response.status_code == 200
    assert response.json()["full_name"] == "Head Admin"


def test_last_active_admin_is_kept(client: TestClient, settings: Settings) -> None:
    """Two admins demoting each other at once: the second demotion must fail."""
    me = client.get("/api/auth/me").json()["user"]
    other = client.post("/api/users", json=new_user(username="chief", role="admin")).json()
    assert client.patch(f"/api/users/{other['id']}", json={"role": "reception"}).status_code == 200

    conn = connect(settings.db_path)
    try:
        with pytest.raises(BusinessRuleError, match="At least one active admin is required"):
            user_service.update_user(conn, other["id"], me["id"], UserUpdate(status="disabled"))
    finally:
        conn.close()


def test_non_admins_cannot_manage_users(
    reception_client: TestClient, doctor_client: TestClient, db: sqlite3.Connection
) -> None:
    user_id = db.execute("SELECT id FROM users WHERE username = 'reception'").fetchone()[0]
    for c, role in ((reception_client, "reception"), (doctor_client, "doctor")):
        for response in (
            c.get("/api/users"),
            c.post("/api/users", json=new_user(role="admin")),
            c.patch(f"/api/users/{user_id}", json={"role": "admin"}),
        ):
            assert response.status_code == 403
            assert response.json()["detail"] == f"Your role ({role}) cannot do this"
