from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.services.prediction_service import WaitInput, WaitTimePredictor, heuristic_wait

VALID = {"queue_size": 5, "avg_service_time": 12, "hour_of_day": 11, "doctors_available": 2}


def test_valid_prediction(client: TestClient) -> None:
    response = client.post("/api/predict-waiting-time", json=VALID)
    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "model"
    assert body["model"] == "RandomForestRegressor"
    assert body["in_training_range"] is True
    assert body["predicted_wait_min"] >= 0
    assert body["predicted_wait_min"] == round(body["predicted_wait_min"], 1)
    assert "synthetic" in body["note"]


def test_prediction_outside_training_range(client: TestClient) -> None:
    body = client.post("/api/predict-waiting-time", json={**VALID, "queue_size": 100}).json()
    assert body["in_training_range"] is False


@pytest.mark.parametrize(
    ("field", "value"),
    [("hour_of_day", 24), ("doctors_available", 0), ("queue_size", -1), ("queue_size", 501),
     ("avg_service_time", 0), ("avg_service_time", 241), ("doctors_available", 101)],
)
def test_prediction_validation_422(client: TestClient, field: str, value: float) -> None:
    response = client.post("/api/predict-waiting-time", json={**VALID, field: value})
    assert response.status_code == 422


def test_prediction_hour_over_23_422(client: TestClient) -> None:
    assert client.post(
        "/api/predict-waiting-time", json={**VALID, "hour_of_day": 25}
    ).status_code == 422


def test_prediction_zero_doctors_422(client: TestClient) -> None:
    assert client.post(
        "/api/predict-waiting-time", json={**VALID, "doctors_available": 0}
    ).status_code == 422


def test_prediction_without_model_503(no_model_client: TestClient) -> None:
    response = no_model_client.post("/api/predict-waiting-time", json=VALID)
    assert response.status_code == 503
    assert response.json() == {"detail": "Model not loaded"}


def test_predictor_tolerates_missing_and_corrupt_files(tmp_path: Path) -> None:
    missing = WaitTimePredictor.from_files(tmp_path / "none.pkl", tmp_path / "none.json")
    assert missing.loaded is False
    assert missing.info() == {"loaded": False}

    corrupt_model = tmp_path / "bad.pkl"
    corrupt_model.write_bytes(b"not a pickle")
    corrupt_meta = tmp_path / "bad.json"
    corrupt_meta.write_text("{oops", encoding="utf-8")
    corrupt = WaitTimePredictor.from_files(corrupt_model, corrupt_meta)
    assert corrupt.loaded is False

    item = WaitInput(3, 10, 11, 2)
    assert corrupt.estimate([item]) == ([15.0], "heuristic")


def test_in_training_range_without_meta_ranges(
    model_files: tuple[Path, Path], tmp_path: Path
) -> None:
    model_path, _ = model_files
    meta = tmp_path / "meta.json"
    meta.write_text(json.dumps({"model": "RandomForestRegressor"}), encoding="utf-8")
    predictor = WaitTimePredictor.from_files(model_path, meta)
    assert predictor.loaded
    assert predictor.in_training_range(WaitInput(400, 200, 2, 90)) is True


def test_in_training_range_respects_load_rule() -> None:
    meta = {
        "feature_ranges": {"queue_size": {"min": 0, "max": 40}, "doctors_available": {"min": 1, "max": 6}},
        "max_queue_per_doctor": 12,
    }
    predictor = WaitTimePredictor(model=None, meta=meta)
    assert predictor.in_training_range(WaitInput(12, 15, 11, 1)) is True
    assert predictor.in_training_range(WaitInput(30, 15, 11, 1)) is False  # 30 > 12 × 1
    assert predictor.in_training_range(WaitInput(30, 15, 11, 3)) is True


def test_heuristic_wait() -> None:
    assert heuristic_wait(WaitInput(3, 20, 10, 2)) == 30.0
    assert heuristic_wait(WaitInput(3, 20, 10, 0)) == 60.0
    assert heuristic_wait(WaitInput(0, 20, 10, 2)) == 0.0
