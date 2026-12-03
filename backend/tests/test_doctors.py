from __future__ import annotations

from fastapi.testclient import TestClient

from app.core.constants import DEFAULT_DOCTORS


def test_doctor_list(client: TestClient) -> None:
    response = client.get("/api/doctors")
    assert response.status_code == 200
    doctors = response.json()
    assert [d["name"] for d in doctors] == [name for name, _, _ in DEFAULT_DOCTORS]
    assert doctors[0] == {
        "id": 1, "name": "Dr. Anil Deshmukh", "department": "General Medicine",
        "qualification": "MBBS, MD (Medicine)", "available": True,
    }


def test_doctor_list_filtered(client: TestClient) -> None:
    cardiology = client.get("/api/doctors", params={"department": "Cardiology"}).json()
    assert [d["id"] for d in cardiology] == [3, 4]
    assert client.get("/api/doctors", params={"department": "Nope"}).status_code == 400


def test_create_doctor(client: TestClient) -> None:
    response = client.post("/api/doctors", json={
        "name": "  Dr. Asha Kale ", "department": "ENT", "qualification": "MBBS, MS (ENT)",
    })
    assert response.status_code == 201
    body = response.json()
    assert body["name"] == "Dr. Asha Kale"
    assert body["available"] is True
    assert body["id"] == 10
    assert client.get("/api/departments").json()[-1]["doctors_total"] == 2
    assert client.get("/api/activity").json()[0]["type"] == "doctor_added"


def test_create_doctor_validation(client: TestClient) -> None:
    good = {"name": "Dr. X Y", "department": "ENT", "qualification": "MBBS"}
    assert client.post("/api/doctors", json={**good, "department": "Nope"}).status_code == 400
    assert client.post("/api/doctors", json={**good, "name": "D"}).status_code == 422
    assert client.post("/api/doctors", json={**good, "qualification": ""}).status_code == 422


def test_set_doctor_busy(client: TestClient) -> None:
    response = client.put("/api/doctors/3/availability", json={"available": False})
    assert response.status_code == 200
    assert response.json()["available"] is False
    cardiology = client.get("/api/departments").json()[1]
    assert cardiology["doctors_available"] == 1
    entry = client.get("/api/activity").json()[0]
    assert entry["type"] == "doctor_availability"
    assert entry["message"] == "Dr. Meera Kulkarni marked unavailable"

    assert client.put("/api/doctors/3/availability", json={"available": True}).json()["available"]


def test_unknown_doctor_404(client: TestClient) -> None:
    response = client.put("/api/doctors/999/availability", json={"available": False})
    assert response.status_code == 404
    assert response.json()["detail"] == "Doctor 999 not found"
