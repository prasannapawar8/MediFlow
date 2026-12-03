from __future__ import annotations

import re
import sqlite3

import pytest
from fastapi.testclient import TestClient

from tests.conftest import RegisterFn, patient_payload

RECEIPT = re.compile(r"^RCPT-\d{8}-\d{4}$")


def test_register_valid_patient_returns_token(client: TestClient) -> None:
    response = client.post("/api/patients/register", json=patient_payload())
    assert response.status_code == 201
    body = response.json()
    assert body["token"] == "T001"
    assert body["id"] == 1
    assert body["status"] == "Waiting"
    assert body["priority"] == "Normal"
    assert body["amount_paid"] == 600
    assert body["payment_method"] == "cash"
    assert body["payment_ref"] is None
    assert RECEIPT.match(body["payment_id"])
    assert body["paid_at"] is not None
    assert body["queue_position"] == 1
    assert body["estimate_source"] == "model"
    assert body["estimated_wait_min"] >= 0
    assert body["called_at"] is None


def test_tokens_are_sequential(register: RegisterFn) -> None:
    assert [register()["token"] for _ in range(3)] == ["T001", "T002", "T003"]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("gender", "Unknown"),
        ("mobile", "12345"),
        ("mobile", "98765abcde"),
        ("age", 121),
        ("age", -1),
        ("name", " A "),
        ("place", "P"),
        ("priority", "Urgent"),
        ("payment", {"method": "cheque"}),
        ("payment", {"method": "upi", "reference": "x" * 65}),
        ("payment", {"method": "online", "razorpay_order_id": "order_1"}),
    ],
)
def test_register_validation_errors(client: TestClient, field: str, value: object) -> None:
    response = client.post("/api/patients/register", json=patient_payload(**{field: value}))
    assert response.status_code == 422


def test_register_invalid_gender_422(client: TestClient) -> None:
    assert client.post(
        "/api/patients/register", json=patient_payload(gender="Robot")
    ).status_code == 422


def test_register_short_mobile_422(client: TestClient) -> None:
    assert client.post(
        "/api/patients/register", json=patient_payload(mobile="98765")
    ).status_code == 422


def test_register_age_over_120_422(client: TestClient) -> None:
    assert client.post("/api/patients/register", json=patient_payload(age=130)).status_code == 422


def test_register_unknown_department_400(client: TestClient) -> None:
    response = client.post("/api/patients/register", json=patient_payload(department="Astrology"))
    assert response.status_code == 400
    assert "Astrology" in response.json()["detail"]


def test_mobile_is_cleaned_and_name_trimmed(register: RegisterFn) -> None:
    patient = register(mobile="+91 98765-43210", name="  Riya Sharma  ")
    assert patient["mobile"] == "+919876543210"
    assert patient["name"] == "Riya Sharma"
    assert register(mobile="(020) 2612-3456")["mobile"] == "02026123456"


def test_department_is_case_insensitive(register: RegisterFn) -> None:
    assert register(department="cardiology")["department"] == "Cardiology"


def test_get_existing_token(client: TestClient, register: RegisterFn) -> None:
    created = register()
    response = client.get(f"/api/patients/{created['token']}")
    assert response.status_code == 200
    assert response.json() == created
    assert client.get("/api/patients/t001").json()["token"] == "T001"


def test_get_unknown_token_404(client: TestClient) -> None:
    response = client.get("/api/patients/T999")
    assert response.status_code == 404
    assert response.json()["detail"] == "Patient T999 not found"


def test_list_patients_newest_first_with_filters(client: TestClient, register: RegisterFn) -> None:
    register()
    register(department="ENT")
    register(department="ENT")
    client.post("/api/queue/ENT/call-next")

    tokens = [p["token"] for p in client.get("/api/patients").json()]
    assert tokens == ["T003", "T002", "T001"]

    ent = client.get("/api/patients", params={"department": "ENT"}).json()
    assert [p["token"] for p in ent] == ["T003", "T002"]
    assert ent[0]["queue_position"] == 1
    assert ent[1]["queue_position"] is None

    called = client.get("/api/patients", params={"status": "Called"}).json()
    assert [p["token"] for p in called] == ["T002"]
    assert len(client.get("/api/patients", params={"limit": 1}).json()) == 1


def test_list_patients_bad_filters(client: TestClient) -> None:
    assert client.get("/api/patients", params={"department": "Nope"}).status_code == 400
    assert client.get("/api/patients", params={"status": "Sleeping"}).status_code == 400
    assert client.get("/api/patients", params={"limit": 501}).status_code == 422


def test_register_without_payment_is_unpaid(register: RegisterFn) -> None:
    patient = register(payment=None)
    assert patient["payment_id"] is None
    assert patient["amount_paid"] is None
    assert patient["payment_method"] is None
    assert patient["paid_at"] is None


def test_server_decides_amount(register: RegisterFn) -> None:
    """A client-sent amount is ignored: the department fee is charged."""
    patient = register(department="Neurology", payment={"method": "card", "amount": 1})
    assert patient["amount_paid"] == 700
    assert register(department="ENT", amount_paid=1)["amount_paid"] == 450


def test_confirm_payment(client: TestClient, register: RegisterFn) -> None:
    register(payment=None)
    response = client.post(
        "/api/patients/t001/confirm-payment",
        json={"method": "upi", "reference": "  UTR 4021 9988 7711 ", "amount": 5},
    )
    assert response.status_code == 200
    body = response.json()
    assert RECEIPT.match(body["payment_id"])
    assert body["amount_paid"] == 600
    assert body["payment_method"] == "upi"
    assert body["payment_ref"] == "UTR 4021 9988 7711"
    assert body["queue_position"] == 1
    entry = client.get("/api/activity").json()[0]
    assert entry["type"] == "payment_confirmed"
    assert body["payment_id"] in entry["message"]


def test_confirm_payment_twice_409(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    response = client.post(
        f"/api/patients/{patient['token']}/confirm-payment", json={"method": "cash"}
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "Already paid"
    current = client.get(f"/api/patients/{patient['token']}").json()
    assert current["payment_id"] == patient["payment_id"]


def test_confirm_payment_errors(client: TestClient) -> None:
    payment = {"method": "cash"}
    assert client.post("/api/patients/T404/confirm-payment", json=payment).status_code == 404
    old_shape = {"payment_id": "pay_xyz", "amount": 600}
    assert client.post("/api/patients/T001/confirm-payment", json=old_shape).status_code == 422


def test_estimate_snapshot_stored(register: RegisterFn, db: sqlite3.Connection) -> None:
    register()
    patient = register()
    assert patient["estimate_at_registration_min"] == patient["estimated_wait_min"]
    row = db.execute(
        "SELECT estimate_source_at_registration, est_queue_size, est_avg_service_time, est_hour, "
        "est_doctors_available FROM patients WHERE id = ?",
        (patient["id"],),
    ).fetchone()
    assert row["estimate_source_at_registration"] == "model"
    assert row["est_queue_size"] == 2
    assert row["est_avg_service_time"] == 20
    assert 0 <= row["est_hour"] <= 23
    assert row["est_doctors_available"] == 2


def test_complete_before_start_409(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    response = client.post(f"/api/patients/{patient['token']}/complete")
    assert response.status_code == 409
    assert "Waiting" in response.json()["detail"]


def test_start_requires_called(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    assert client.post(f"/api/patients/{patient['token']}/start").status_code == 409


def test_start_consultation(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    client.post("/api/queue/Cardiology/call-next")
    response = client.post(f"/api/patients/{patient['token']}/start")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "In Consultation"
    assert body["started_at"] is not None
    assert body["queue_position"] is None
    assert client.post(f"/api/patients/{patient['token']}/start").status_code == 409


def test_complete_consultation(client: TestClient, register: RegisterFn) -> None:
    patient = register()
    client.post("/api/queue/Cardiology/call-next")
    client.post(f"/api/patients/{patient['token']}/start")
    response = client.post(f"/api/patients/{patient['token']}/complete")
    assert response.status_code == 200
    assert response.json()["status"] == "Completed"
    assert response.json()["completed_at"] is not None
    assert client.post(f"/api/patients/{patient['token']}/complete").status_code == 409


def test_transitions_unknown_token_404(client: TestClient) -> None:
    assert client.post("/api/patients/T777/start").status_code == 404
    assert client.post("/api/patients/T777/complete").status_code == 404
