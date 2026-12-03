from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.services import appointment_service

TODAY = date.today()
TOMORROW = TODAY + timedelta(days=1)


@pytest.fixture(autouse=True)
def morning_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    """Pin "now" to 09:00 today so same-day bookings are valid whenever the suite runs."""
    fixed = datetime.combine(TODAY, time(9, 0))
    monkeypatch.setattr(appointment_service, "now", lambda: fixed)


def appointment_payload(**overrides: Any) -> dict[str, Any]:
    payload = {
        "patient_name": "Kunal Patil", "mobile": "98220-12345", "department": "Cardiology",
        "doctor_id": 3, "date": TOMORROW.isoformat(), "time": "11:30", "reason": "Follow-up",
        "payment_id": None, "amount_paid": None,
    }
    payload.update(overrides)
    return payload


def book(client: TestClient, **overrides: Any) -> dict[str, Any]:
    response = client.post("/api/appointments", json=appointment_payload(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def test_valid_appointment(client: TestClient) -> None:
    body = book(client)
    assert body["id"] == 1
    assert body["patient_name"] == "Kunal Patil"
    assert body["mobile"] == "9822012345"
    assert body["doctor_name"] == "Dr. Meera Kulkarni"
    assert body["date"] == TOMORROW.isoformat()
    assert body["status"] == "Scheduled"
    assert body["fee"] == 1200
    assert body["payment_id"] is None
    assert client.get("/api/activity").json()[0]["type"] == "appointment_booked"


def test_appointment_with_payment_is_confirmed(client: TestClient) -> None:
    body = book(client, payment_id="pay_123", amount_paid=1200, date=TODAY.isoformat())
    assert body["status"] == "Confirmed"
    assert body["amount_paid"] == 1200
    stats = client.get("/api/stats").json()
    assert stats["appointments_today"] == 1
    assert stats["revenue_today"] == 1200


def test_auto_assign_doctor(client: TestClient) -> None:
    assert book(client, doctor_id=None, time="10:00")["doctor_id"] == 3
    client.put("/api/doctors/3/availability", json={"available": False})
    assert book(client, doctor_id=None, time="10:30")["doctor_id"] == 4
    client.put("/api/doctors/4/availability", json={"available": False})
    # Nobody on duty → any doctor of the department.
    assert book(client, doctor_id=None, time="11:00")["doctor_id"] == 3


def test_auto_assign_prefers_doctor_free_at_slot(client: TestClient) -> None:
    assert book(client, doctor_id=3)["doctor_id"] == 3
    assert book(client, doctor_id=None)["doctor_id"] == 4  # Dr 3 is taken at 11:30
    response = client.post("/api/appointments", json=appointment_payload(doctor_id=None))
    assert response.status_code == 400
    assert "booked" in response.json()["detail"]


def test_double_booking_same_doctor_400(client: TestClient) -> None:
    first = book(client)
    response = client.post("/api/appointments", json=appointment_payload())
    assert response.status_code == 400
    assert "already has an appointment" in response.json()["detail"]
    # A cancelled booking frees the slot again.
    client.put(f"/api/appointments/{first['id']}/status", json={"status": "Cancelled"})
    assert book(client)["doctor_id"] == 3


def test_past_time_today_400(client: TestClient) -> None:
    response = client.post(
        "/api/appointments", json=appointment_payload(date=TODAY.isoformat(), time="08:30")
    )
    assert response.status_code == 400
    assert book(client, date=TODAY.isoformat(), time="09:30")["date"] == TODAY.isoformat()


def test_doctor_department_mismatch_400(client: TestClient) -> None:
    response = client.post("/api/appointments", json=appointment_payload(doctor_id=1))
    assert response.status_code == 400
    assert "Cardiology" in response.json()["detail"]


def test_unknown_doctor_400(client: TestClient) -> None:
    assert client.post(
        "/api/appointments", json=appointment_payload(doctor_id=999)
    ).status_code == 400


def test_past_date_400(client: TestClient) -> None:
    yesterday = (TODAY - timedelta(days=1)).isoformat()
    response = client.post("/api/appointments", json=appointment_payload(date=yesterday))
    assert response.status_code == 400
    assert "past" in response.json()["detail"]


def test_unknown_department_400(client: TestClient) -> None:
    assert client.post(
        "/api/appointments", json=appointment_payload(department="Nope")
    ).status_code == 400


@pytest.mark.parametrize(
    ("field", "value"),
    [("time", "25:00"), ("time", "9:30"), ("date", "03-12-2026"), ("mobile", "123"),
     ("patient_name", "K"), ("reason", "x" * 201)],
)
def test_appointment_validation_422(client: TestClient, field: str, value: Any) -> None:
    assert client.post(
        "/api/appointments", json=appointment_payload(**{field: value})
    ).status_code == 422


def test_valid_appointment_status_change(client: TestClient) -> None:
    appointment = book(client)
    response = client.put(
        f"/api/appointments/{appointment['id']}/status", json={"status": "Completed"}
    )
    assert response.status_code == 200
    assert response.json()["status"] == "Completed"
    assert client.get("/api/activity").json()[0]["type"] == "appointment_status"


def test_invalid_appointment_status_400(client: TestClient) -> None:
    appointment = book(client)
    response = client.put(f"/api/appointments/{appointment['id']}/status", json={"status": "Done"})
    assert response.status_code == 400


def test_status_change_unknown_id_404(client: TestClient) -> None:
    response = client.put("/api/appointments/99/status", json={"status": "Cancelled"})
    assert response.status_code == 404


def test_confirm_appointment_payment(client: TestClient) -> None:
    appointment = book(client)
    response = client.post(
        f"/api/appointments/{appointment['id']}/confirm-payment",
        json={"payment_id": "pay_abc", "amount": 1200},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "Confirmed"
    assert body["payment_id"] == "pay_abc"
    assert body["amount_paid"] == 1200
    assert client.get("/api/activity").json()[0]["type"] == "payment_confirmed"
    assert client.post(
        "/api/appointments/99/confirm-payment", json={"payment_id": "p", "amount": 1}
    ).status_code == 404


def test_list_appointments_ordered_and_filtered(client: TestClient) -> None:
    book(client, date=TOMORROW.isoformat(), time="09:00")
    book(client, date=TODAY.isoformat(), time="18:00", department="ENT", doctor_id=None)
    book(client, date=TODAY.isoformat(), time="10:00")

    listed = client.get("/api/appointments").json()
    assert [a["id"] for a in listed] == [3, 2, 1]
    assert [a["id"] for a in client.get(
        "/api/appointments", params={"date": TODAY.isoformat()}
    ).json()] == [3, 2]
    assert [a["id"] for a in client.get(
        "/api/appointments", params={"department": "ENT"}
    ).json()] == [2]
    assert client.get("/api/appointments", params={"status": "Scheduled"}).json()[0]["id"] == 3
    assert client.get("/api/appointments", params={"status": "Nope"}).status_code == 400


def test_slot_label_is_human_readable() -> None:
    assert appointment_service.slot_label("2026-12-04", "17:30") == "4 Dec, 5:30 PM"
    assert appointment_service.slot_label(date(2026, 1, 9), "09:05") == "9 Jan, 9:05 AM"


def test_activity_message_uses_readable_slot(client: TestClient) -> None:
    book(client, date=TOMORROW.isoformat(), time="15:30")
    message = client.get("/api/activity").json()[0]["message"]
    assert f"{TOMORROW.day} {TOMORROW:%b}, 3:30 PM" in message
