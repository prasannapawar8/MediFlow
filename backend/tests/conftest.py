from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sklearn.ensemble import RandomForestRegressor

from app.core.config import Settings
from app.core.constants import MODEL_FEATURES
from app.main import create_app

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


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def no_model_client(settings: Settings, tmp_path: Path) -> Iterator[TestClient]:
    missing = settings.model_copy(update={
        "model_path": tmp_path / "missing.pkl",
        "model_meta_path": tmp_path / "missing.json",
    })
    with TestClient(create_app(missing)) as test_client:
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
        "payment_id": "DEMO_1733200000_ab12",
        "amount_paid": 600,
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
