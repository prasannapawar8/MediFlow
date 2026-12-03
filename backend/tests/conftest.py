from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterator
from functools import cache
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sklearn.ensemble import RandomForestRegressor

from app.api.security import CSRF_HEADER, CSRF_VALUE
from app.core.config import Settings
from app.core.constants import MODEL_FEATURES, Role, UserStatus
from app.core.security import SESSION_COOKIE, hash_password
from app.db.connection import connect
from app.main import create_app
from app.services import auth_service

TINY_RANGES = {
    "queue_size": (0, 40),
    "avg_service_time": (5, 30),
    "hour_of_day": (8, 20),
    "doctors_available": (1, 6),
}


@pytest.fixture(scope="session")
def model_files(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path]:
    """A tiny RandomForest + metadata, so tests never depend on ml/models."""
    rng = np.random.default_rng(0)
    n = 200
    frame = pd.DataFrame({
        feature: rng.integers(low, high + 1, n) for feature, (low, high) in TINY_RANGES.items()
    })[list(MODEL_FEATURES)]
    target = frame.queue_size * frame.avg_service_time / frame.doctors_available
    model = RandomForestRegressor(n_estimators=10, random_state=0).fit(frame, target)

    directory = tmp_path_factory.mktemp("model")
    model_path, meta_path = directory / "model.pkl", directory / "meta.json"
    joblib.dump(model, model_path)
    meta = {
        "model": "RandomForestRegressor",
        "n_estimators": 10,
        "trained_at": "2026-12-03T09:00:00",
        "dataset": "test-synthetic",
        "n_samples": n,
        "train_size": 150,
        "test_size": 50,
        "metrics": {"mae": 1.0, "rmse": 2.0, "r2": 0.9},
        "feature_importance": [
            {"feature": f, "importance": round(float(i), 4)}
            for f, i in zip(MODEL_FEATURES, model.feature_importances_)
        ],
        "feature_ranges": {f: {"min": lo, "max": hi} for f, (lo, hi) in TINY_RANGES.items()},
        "note": "Synthetic data.",
    }
    meta_path.write_text(json.dumps(meta), encoding="utf-8")
    return model_path, meta_path


@pytest.fixture
def settings(tmp_path: Path, model_files: tuple[Path, Path]) -> Settings:
    model_path, meta_path = model_files
    return Settings(
        db_path=tmp_path / "data" / "test.db",
        model_path=model_path,
        model_meta_path=meta_path,
        frontend_dir=tmp_path / "no-frontend",
    )


@pytest.fixture
def app(settings: Settings) -> FastAPI:
    return create_app(settings)


# ---- authentication helpers -------------------------------------------------------------------

TEST_PASSWORD = "Passw0rd-test"
TEST_USERS = {  # role → (username, full name, department)
    Role.ADMIN: ("admin", "Test Admin", None),
    Role.RECEPTION: ("reception", "Asha Patil", None),
    Role.DOCTOR: ("doctor", "Dr. Test Doctor", "Cardiology"),
}


@cache
def _test_password_hash() -> str:
    return hash_password(TEST_PASSWORD)  # scrypt once per test session, not per user


def add_user(
    db_path: Path,
    username: str,
    role: str,
    full_name: str | None = None,
    department: str | None = None,
    status: str = UserStatus.ACTIVE,
    must_change_password: bool = False,
) -> int:
    """Insert a user with password ``TEST_PASSWORD`` (or return the existing id)."""
    conn = connect(db_path)
    try:
        row = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
        if row is not None:
            return row["id"]
        return conn.execute(
            "INSERT INTO users (username, full_name, password_hash, role, department, status, "
            "must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, '2026-12-03T09:00:00')",
            (username, full_name or username.title(), _test_password_hash(), role, department,
             status, int(must_change_password)),
        ).lastrowid
    finally:
        conn.close()


def sign_in(client: TestClient, db_path: Path, role: str = Role.ADMIN) -> int:
    """Sign ``client`` in as the standard test user of ``role`` and send the CSRF header."""
    username, full_name, department = TEST_USERS[role]
    user_id = add_user(db_path, username, role, full_name, department)
    conn = connect(db_path)
    try:
        token = auth_service.create_session(conn, user_id, hours=12)
    finally:
        conn.close()
    client.cookies.set(SESSION_COOKIE, token)
    client.headers[CSRF_HEADER] = CSRF_VALUE
    return user_id


@pytest.fixture
def client(app: FastAPI, settings: Settings) -> Iterator[TestClient]:
    """Signed in as an admin, sending ``X-Requested-With: MediFlow`` by default."""
    with TestClient(app) as test_client:
        sign_in(test_client, settings.db_path, Role.ADMIN)
        yield test_client


@pytest.fixture
def anon_client(app: FastAPI) -> Iterator[TestClient]:
    """Not signed in (but sends the CSRF header, so 401/403 come from auth, not CSRF)."""
    with TestClient(app, headers={CSRF_HEADER: CSRF_VALUE}) as test_client:
        yield test_client


@pytest.fixture
def reception_client(app: FastAPI, settings: Settings) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        sign_in(test_client, settings.db_path, Role.RECEPTION)
        yield test_client


@pytest.fixture
def doctor_client(app: FastAPI, settings: Settings) -> Iterator[TestClient]:
    """Signed in as a Cardiology doctor."""
    with TestClient(app) as test_client:
        sign_in(test_client, settings.db_path, Role.DOCTOR)
        yield test_client


@pytest.fixture
def no_model_client(settings: Settings, tmp_path: Path) -> Iterator[TestClient]:
    missing = settings.model_copy(update={
        "model_path": tmp_path / "missing.pkl",
        "model_meta_path": tmp_path / "missing.json",
    })
    with TestClient(create_app(missing)) as test_client:
        sign_in(test_client, missing.db_path, Role.ADMIN)
        yield test_client


@pytest.fixture
def db(settings: Settings, client: TestClient) -> Iterator[sqlite3.Connection]:
    """Direct connection to the test database (after the app initialised it)."""
    conn = sqlite3.connect(settings.db_path, autocommit=True)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()


def patient_payload(**overrides: Any) -> dict[str, Any]:
    payload = {
        "name": "Riya Sharma",
        "age": 34,
        "gender": "Female",
        "mobile": "9876543210",
        "place": "Pune",
        "department": "Cardiology",
        "priority": "Normal",
        "payment": {"method": "cash"},
    }
    payload.update(overrides)
    return payload


RegisterFn = Callable[..., dict[str, Any]]


@pytest.fixture
def register(client: TestClient) -> RegisterFn:
    def _register(**overrides: Any) -> dict[str, Any]:
        response = client.post("/api/patients/register", json=patient_payload(**overrides))
        assert response.status_code == 201, response.text
        return response.json()

    return _register
