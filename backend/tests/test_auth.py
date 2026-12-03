from __future__ import annotations

import sqlite3

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.constants import Role, UserStatus
from app.core.security import SESSION_COOKIE, hash_password, verify_password
from app.main import create_app
from tests.conftest import TEST_PASSWORD, add_user

CSRF = {"X-Requested-With": "MediFlow"}
SETUP = {
    "hospital_name": "Sai Multispeciality Hospital",
    "full_name": "Dr. R. Kulkarni",
    "username": "admin",
    "password": "Hospital2026",
}


def login(client: TestClient, username: str, password: str = TEST_PASSWORD) -> httpx.Response:
    return client.post("/api/auth/login", json={"username": username, "password": password})


def new_client(app: FastAPI) -> TestClient:
    return TestClient(app, headers=CSRF)


# ---- passwords ------------------------------------------------------------------------------------

def test_password_hash_roundtrip() -> None:
    stored = hash_password("s3cret-pass")
    assert stored.startswith("scrypt$16384$8$1$")
    assert verify_password("s3cret-pass", stored)
    assert not verify_password("s3cret-Pass", stored)
    assert hash_password("s3cret-pass") != stored  # random salt
    assert not verify_password("anything", "not-a-hash")


# ---- setup ----------------------------------------------------------------------------------------

def test_setup_flow(anon_client: TestClient) -> None:
    assert anon_client.get("/api/setup/status").json() == {"needs_setup": True}
    assert anon_client.get("/api/config").json()["needs_setup"] is True

    response = anon_client.post("/api/setup", json={**SETUP, "username": "Admin"})
    assert response.status_code == 201, response.text
    user = response.json()["user"]
    assert user["username"] == "admin"
    assert user["role"] == "admin"
    assert user["status"] == "active"
    assert user["must_change_password"] is False
    assert user["last_login_at"] is not None
    assert SESSION_COOKIE in response.cookies

    assert anon_client.get("/api/auth/me").json()["user"]["full_name"] == "Dr. R. Kulkarni"
    assert anon_client.get("/api/setup/status").json() == {"needs_setup": False}
    config = anon_client.get("/api/config").json()
    assert config["hospital_name"] == "Sai Multispeciality Hospital"
    assert config["needs_setup"] is False

    again = anon_client.post("/api/setup", json={**SETUP, "username": "other"})
    assert again.status_code == 403
    assert again.json()["detail"] == "Setup is already complete"


def test_setup_refused_once_users_exist(client: TestClient, anon_client: TestClient) -> None:
    response = anon_client.post("/api/setup", json=SETUP)
    assert response.status_code == 403
    assert response.json()["detail"] == "Setup is already complete"


def test_setup_validation(anon_client: TestClient) -> None:
    for bad in ({"password": "onlyletters"}, {"password": "12345678"}, {"password": "a1"},
                {"username": "1admin"}, {"username": "ad"}, {"username": "has space"},
                {"hospital_name": "X"}, {"full_name": ""}):
        assert anon_client.post("/api/setup", json={**SETUP, **bad}).status_code == 422, bad
    assert anon_client.get("/api/setup/status").json() == {"needs_setup": True}


def test_env_admin_created_at_startup(settings: Settings) -> None:
    configured = settings.model_copy(update={"admin_username": "Chief", "admin_password": "Boot1234"})
    with new_client(create_app(configured)) as c:
        assert c.get("/api/setup/status").json() == {"needs_setup": False}
        response = login(c, "chief", "Boot1234")
        assert response.status_code == 200
        assert response.json()["user"]["role"] == "admin"
    with new_client(create_app(configured)) as c:  # restart: no second admin
        assert c.get("/api/users").status_code == 401
        assert login(c, "chief", "Boot1234").status_code == 200
        assert len(c.get("/api/users").json()) == 1


# ---- login ----------------------------------------------------------------------------------------

def test_login_success(anon_client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION, "Asha Patil")
    response = login(anon_client, "  ASHA ")
    assert response.status_code == 200, response.text
    user = response.json()["user"]
    assert user["username"] == "asha"
    assert user["role"] == "reception"
    assert user["last_login_at"] is not None
    assert "password_hash" not in user

    cookie = response.headers["set-cookie"]
    assert cookie.startswith(f"{SESSION_COOKIE}=")
    for flag in ("HttpOnly", "Max-Age=43200", "Path=/", "SameSite=lax"):
        assert flag in cookie
    assert "Secure" not in cookie  # development
    assert anon_client.get("/api/auth/me").json()["user"]["username"] == "asha"


def test_session_token_is_stored_hashed(anon_client: TestClient, settings: Settings,
                                         db: sqlite3.Connection) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    token = login(anon_client, "asha").cookies[SESSION_COOKIE]
    hashes = [row[0] for row in db.execute("SELECT token_hash FROM sessions")]
    assert token not in hashes
    assert len(hashes[-1]) == 64


def test_login_wrong_credentials(anon_client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    for username, password in (("asha", "Wrong-pass1"), ("nobody", TEST_PASSWORD)):
        response = login(anon_client, username, password)
        assert response.status_code == 401
        assert response.json()["detail"] == "Invalid username or password"
        assert SESSION_COOKIE not in response.cookies


def test_login_pending_and_disabled(anon_client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "newbie", Role.RECEPTION, status=UserStatus.PENDING)
    add_user(settings.db_path, "gone", Role.DOCTOR, department="ENT", status=UserStatus.DISABLED)
    pending = login(anon_client, "newbie")
    assert pending.status_code == 403
    assert pending.json()["detail"] == "Your account is waiting for admin approval"
    disabled = login(anon_client, "gone")
    assert disabled.status_code == 403
    assert disabled.json()["detail"] == "Your account has been disabled"
    # A wrong password never reveals the account state.
    assert login(anon_client, "newbie", "Wrong-pass1").status_code == 401


def test_login_lockout(anon_client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    add_user(settings.db_path, "ravi", Role.RECEPTION)
    for _ in range(5):
        assert login(anon_client, "asha", "Wrong-pass1").status_code == 401

    locked = login(anon_client, "asha")  # even the right password is refused now
    assert locked.status_code == 429
    assert 0 < int(locked.headers["Retry-After"]) <= 15 * 60
    assert "try again" in locked.json()["detail"]
    assert login(anon_client, "ASHA").status_code == 429  # same normalised username
    assert login(anon_client, "ravi").status_code == 200  # other usernames unaffected


def test_successful_login_resets_failures(anon_client: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    for _ in range(4):
        login(anon_client, "asha", "Wrong-pass1")
    assert login(anon_client, "asha").status_code == 200
    for _ in range(4):
        login(anon_client, "asha", "Wrong-pass1")
    assert login(anon_client, "asha").status_code == 200


def test_login_requires_csrf_header(app: FastAPI) -> None:
    with TestClient(app) as c:
        response = c.post("/api/auth/login", json={"username": "a", "password": "b"})
        assert response.status_code == 403
        assert response.json()["detail"] == "Missing X-Requested-With header"


# ---- sessions -------------------------------------------------------------------------------------

def test_logout_revokes_session(app: FastAPI, settings: Settings) -> None:
    with new_client(app) as c:
        add_user(settings.db_path, "asha", Role.RECEPTION)
        token = login(c, "asha").cookies[SESSION_COOKIE]
        response = c.post("/api/auth/logout")
        assert response.status_code == 204
        assert f'{SESSION_COOKIE}=""' in response.headers["set-cookie"]
        assert "Max-Age=0" in response.headers["set-cookie"]
        assert c.get("/api/auth/me").status_code == 401

    with new_client(app) as replay:  # the old token is dead server-side, not just forgotten
        replay.cookies.set(SESSION_COOKIE, token)
        assert replay.get("/api/auth/me").status_code == 401


def test_logout_without_session(anon_client: TestClient) -> None:
    assert anon_client.post("/api/auth/logout").status_code == 204


def test_me(client: TestClient, anon_client: TestClient) -> None:
    user = client.get("/api/auth/me").json()["user"]
    assert user["username"] == "admin"
    assert user["role"] == "admin"
    response = anon_client.get("/api/auth/me")
    assert response.status_code == 401
    assert response.json()["detail"] == "Not signed in"


def test_expired_session(client: TestClient, db: sqlite3.Connection) -> None:
    db.execute("UPDATE sessions SET expires_at = '2000-01-01T00:00:00'")
    assert client.get("/api/auth/me").status_code == 401


def test_garbage_cookie(anon_client: TestClient) -> None:
    anon_client.cookies.set(SESSION_COOKIE, "not-a-real-token")
    assert anon_client.get("/api/auth/me").status_code == 401


# ---- change password ------------------------------------------------------------------------------

def test_change_password_revokes_other_sessions(app: FastAPI, settings: Settings) -> None:
    with new_client(app) as desk, new_client(app) as laptop:
        add_user(settings.db_path, "asha", Role.RECEPTION)
        assert login(desk, "asha").status_code == 200
        assert login(laptop, "asha").status_code == 200

        wrong = desk.post("/api/auth/change-password",
                          json={"current_password": "Nope-1234", "new_password": "NewPass123"})
        assert wrong.status_code == 400
        assert wrong.json()["detail"] == "Current password is incorrect"

        weak = desk.post("/api/auth/change-password",
                         json={"current_password": TEST_PASSWORD, "new_password": "short"})
        assert weak.status_code == 422

        ok = desk.post("/api/auth/change-password",
                       json={"current_password": TEST_PASSWORD, "new_password": "NewPass123"})
        assert ok.status_code == 204
        assert desk.get("/api/auth/me").status_code == 200  # this session stays
        assert laptop.get("/api/auth/me").status_code == 401  # others are signed out

    with new_client(app) as c:
        assert login(c, "asha").status_code == 401
        assert login(c, "asha", "NewPass123").status_code == 200


def test_must_change_password_cleared(client: TestClient, app: FastAPI) -> None:
    created = client.post("/api/users", json={
        "full_name": "Ravi Kumar", "username": "ravi", "password": "Temp1234", "role": "reception",
    })
    assert created.json()["must_change_password"] is True
    with new_client(app) as c:
        assert login(c, "ravi", "Temp1234").json()["user"]["must_change_password"] is True
        c.post("/api/auth/change-password",
               json={"current_password": "Temp1234", "new_password": "Mine5678"})
        assert c.get("/api/auth/me").json()["user"]["must_change_password"] is False


# ---- signup ---------------------------------------------------------------------------------------

SIGNUP = {"full_name": "Asha Patil", "username": "asha", "password": "Desk2026x",
          "role": "reception", "department": "Cardiology"}


def test_signup_creates_pending_account(client: TestClient, anon_client: TestClient) -> None:
    response = anon_client.post("/api/auth/signup", json=SIGNUP)
    assert response.status_code == 201, response.text
    user = response.json()["user"]
    assert user["status"] == "pending"
    assert user["department"] is None  # ignored for reception
    assert SESSION_COOKIE not in response.cookies
    assert anon_client.get("/api/auth/me").status_code == 401

    assert login(anon_client, "asha", "Desk2026x").status_code == 403
    entry = client.get("/api/activity").json()[0]
    assert entry["type"] == "user_signup"
    assert entry["actor"] is None
    assert "Asha Patil" in entry["message"]


def test_signup_rules(client: TestClient, anon_client: TestClient) -> None:
    doctor = {**SIGNUP, "username": "meera", "role": "doctor"}
    assert anon_client.post("/api/auth/signup", json={**doctor, "department": None}).status_code == 400
    assert anon_client.post("/api/auth/signup",
                            json={**doctor, "department": "Astrology"}).status_code == 400
    ok = anon_client.post("/api/auth/signup", json={**doctor, "department": "cardiology"})
    assert ok.status_code == 201
    assert ok.json()["user"]["department"] == "Cardiology"

    assert anon_client.post("/api/auth/signup", json={**SIGNUP, "role": "admin"}).status_code == 422
    assert anon_client.post("/api/auth/signup", json=SIGNUP).status_code == 201
    taken = anon_client.post("/api/auth/signup", json={**SIGNUP, "username": "ASHA"})
    assert taken.status_code == 409
    assert anon_client.post("/api/auth/signup", json={**SIGNUP, "username": "admin"}).status_code == 409


def test_signup_turned_off(client: TestClient, anon_client: TestClient) -> None:
    assert client.put("/api/admin/settings", json={"allow_signup": False}).status_code == 200
    response = anon_client.post("/api/auth/signup", json=SIGNUP)
    assert response.status_code == 403
    assert response.json()["detail"] == (
        "Sign-up is turned off — ask your administrator for an account"
    )


def test_signup_default_from_environment(settings: Settings) -> None:
    with new_client(create_app(settings.model_copy(update={"allow_signup": False}))) as c:
        assert c.get("/api/config").json()["allow_signup"] is False
        assert c.post("/api/auth/signup", json=SIGNUP).status_code == 403


def test_login_is_logged(
    anon_client: TestClient, settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    with caplog.at_level("INFO", logger="mediflow.auth"):
        login(anon_client, "asha")
    assert any("'asha' signed in" in record.getMessage() for record in caplog.records)
    assert all(TEST_PASSWORD not in record.getMessage() for record in caplog.records)
