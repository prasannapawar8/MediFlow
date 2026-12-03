from __future__ import annotations

from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.constants import DEPARTMENTS
from tests.conftest import RegisterFn


def test_queue_of_department(client: TestClient, register: RegisterFn) -> None:
    for _ in range(3):
        register()
    register(department="ENT")

    response = client.get("/api/queue/Cardiology")
    assert response.status_code == 200
    body = response.json()
    assert body["department"] == "Cardiology"
    assert body["avg_service_time"] == 20
    assert body["doctors_total"] == 2
    assert body["doctors_available"] == 2
    assert [p["token"] for p in body["waiting"]] == ["T001", "T002", "T003"]
    assert [p["queue_position"] for p in body["waiting"]] == [1, 2, 3]
    assert all(p["estimate_source"] == "model" for p in body["waiting"])
    assert body["called"] == [] and body["in_consultation"] == []


def test_queue_department_with_space_and_case(client: TestClient, register: RegisterFn) -> None:
    register(department="General Medicine")
    assert len(client.get("/api/queue/general medicine").json()["waiting"]) == 1


def test_queue_unknown_department_400(client: TestClient) -> None:
    assert client.get("/api/queue/Astrology").status_code == 400
    assert client.post("/api/queue/Astrology/call-next").status_code == 400


def test_call_next(client: TestClient, register: RegisterFn) -> None:
    register()
    register()
    response = client.post("/api/queue/Cardiology/call-next")
    assert response.status_code == 200
    body = response.json()
    assert body["token"] == "T001"
    assert body["status"] == "Called"
    assert body["called_at"] is not None

    queue = client.get("/api/queue/Cardiology").json()
    assert [p["token"] for p in queue["called"]] == ["T001"]
    assert [(p["token"], p["queue_position"]) for p in queue["waiting"]] == [("T002", 1)]


def test_call_next_empty_queue_404(client: TestClient) -> None:
    response = client.post("/api/queue/Cardiology/call-next")
    assert response.status_code == 404
    assert response.json()["detail"] == "No patients waiting in Cardiology"


def test_emergency_jumps_queue(client: TestClient, register: RegisterFn) -> None:
    register(name="First Normal")
    register(name="Second Normal")
    emergency = register(name="Urgent Case", priority="Emergency")
    assert emergency["queue_position"] == 1

    waiting = client.get("/api/queue/Cardiology").json()["waiting"]
    assert [p["token"] for p in waiting] == ["T003", "T001", "T002"]
    assert [p["queue_position"] for p in waiting] == [1, 2, 3]
    assert client.get("/api/patients/T001").json()["queue_position"] == 2

    assert client.post("/api/queue/Cardiology/call-next").json()["token"] == "T003"
    assert client.post("/api/queue/Cardiology/call-next").json()["token"] == "T001"


def test_queue_columns_after_flow(client: TestClient, register: RegisterFn) -> None:
    for _ in range(3):
        register()
    client.post("/api/queue/Cardiology/call-next")
    client.post("/api/queue/Cardiology/call-next")
    client.post("/api/patients/T001/start")
    queue = client.get("/api/queue/Cardiology").json()
    assert [p["token"] for p in queue["in_consultation"]] == ["T001"]
    assert [p["token"] for p in queue["called"]] == ["T002"]
    assert [p["token"] for p in queue["waiting"]] == ["T003"]


def test_display_board(client: TestClient, register: RegisterFn) -> None:
    for _ in range(6):
        register()
    client.post("/api/queue/Cardiology/call-next")
    client.post("/api/queue/Cardiology/call-next")
    client.post("/api/patients/T002/start")

    response = client.get("/api/display")
    assert response.status_code == 200
    body = response.json()
    assert "server_time" in body
    assert [d["department"] for d in body["departments"]] == [d.name for d in DEPARTMENTS]
    cardiology = body["departments"][1]
    assert cardiology["now_serving"] == [
        {"token": "T002", "status": "In Consultation"},
        {"token": "T001", "status": "Called"},
    ]
    assert cardiology["up_next"] == ["T003", "T004", "T005"]
    assert cardiology["waiting"] == 4
    assert cardiology["estimated_wait_new_min"] >= 0
    ent = body["departments"][-1]
    assert ent["now_serving"] == [] and ent["up_next"] == [] and ent["waiting"] == 0


def test_live_estimate_uses_one_model_call(
    app: FastAPI, client: TestClient, register: RegisterFn
) -> None:
    for _ in range(4):
        register()

    predictor = app.state.predictor
    real_model = predictor._model
    calls: list[int] = []

    class CountingModel:
        def predict(self, frame: Any) -> Any:
            calls.append(len(frame))
            return real_model.predict(frame)

    predictor._model = CountingModel()
    waiting = client.get("/api/queue/Cardiology").json()["waiting"]
    assert len(waiting) == 4
    assert calls == [4]


def test_heuristic_fallback_when_model_missing(no_model_client: TestClient) -> None:
    client = no_model_client
    for _ in range(2):
        client.post("/api/patients/register", json={
            "name": "Fallback Patient", "age": 50, "gender": "Male", "mobile": "9822012345",
            "place": "Pune", "department": "Cardiology",
        })
    waiting = client.get("/api/queue/Cardiology").json()["waiting"]
    # p × 20 min / 2 doctors
    assert [(p["estimated_wait_min"], p["estimate_source"]) for p in waiting] == [
        (10.0, "heuristic"), (20.0, "heuristic"),
    ]

    client.put("/api/doctors/3/availability", json={"available": False})
    client.put("/api/doctors/4/availability", json={"available": False})
    waiting = client.get("/api/queue/Cardiology").json()["waiting"]
    # No doctor available → divide by max(1, 0)
    assert [p["estimated_wait_min"] for p in waiting] == [20.0, 40.0]

    cardiology = client.get("/api/departments").json()[1]
    assert cardiology["doctors_available"] == 0
    assert cardiology["estimated_wait_new_min"] == 60.0
