from __future__ import annotations

import base64
import io
import json
import sqlite3
import urllib.error
import urllib.request
from collections.abc import Iterator
from datetime import date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app
from app.services import payment_service
from tests.conftest import RegisterFn, patient_payload, sign_in

KEY_ID = "rzp_test_key"
KEY_SECRET = "test_secret"
TOMORROW = (date.today() + timedelta(days=1)).isoformat()


class FakeRazorpay:
    """Stands in for ``urllib.request.urlopen``: records requests, returns order ids."""

    def __init__(self) -> None:
        self.requests: list[urllib.request.Request] = []

    def __call__(self, request: urllib.request.Request, timeout: float) -> io.BytesIO:
        self.requests.append(request)
        return io.BytesIO(json.dumps({"id": f"order_T{len(self.requests)}"}).encode())


@pytest.fixture
def razorpay(monkeypatch: pytest.MonkeyPatch) -> FakeRazorpay:
    fake = FakeRazorpay()
    monkeypatch.setattr(payment_service.urllib.request, "urlopen", fake)
    return fake


@pytest.fixture
def online_client(settings: Settings) -> Iterator[TestClient]:
    """Signed-in admin client of an app with Razorpay keys configured."""
    keyed = settings.model_copy(
        update={"razorpay_key_id": KEY_ID, "razorpay_key_secret": KEY_SECRET}
    )
    with TestClient(create_app(keyed)) as test_client:
        sign_in(test_client, keyed.db_path)
        yield test_client


@pytest.fixture
def db_conn(settings: Settings, online_client: TestClient) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(settings.db_path, autocommit=True)
    conn.row_factory = sqlite3.Row
    yield conn
    conn.close()


def online(order_id: str, payment_id: str = "pay_A1", secret: str = KEY_SECRET) -> dict[str, Any]:
    return {
        "method": "online",
        "razorpay_order_id": order_id,
        "razorpay_payment_id": payment_id,
        "razorpay_signature": payment_service.signature(order_id, payment_id, secret),
    }


def order(client: TestClient, **body: Any) -> dict[str, Any]:
    response = client.post("/api/payments/order", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def book(client: TestClient, **overrides: Any) -> dict[str, Any]:
    payload = {"patient_name": "Kunal Patil", "mobile": "9822012345", "department": "Cardiology",
               "doctor_id": 3, "date": TOMORROW, "time": "11:30", **overrides}
    response = client.post("/api/appointments", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


# ---- receipts ---------------------------------------------------------------------------------

def test_receipts_are_sequential_across_patients_and_appointments_and_reset_daily(
    client: TestClient, register: RegisterFn, monkeypatch: pytest.MonkeyPatch
) -> None:
    clock = {"now": datetime(2026, 12, 3, 10, 0, 0)}
    monkeypatch.setattr(payment_service, "now", lambda: clock["now"])

    assert register()["payment_id"] == "RCPT-20261203-0001"
    assert register(payment={"method": "upi"})["payment_id"] == "RCPT-20261203-0002"
    appointment = book(client)
    paid = client.post(f"/api/appointments/{appointment['id']}/confirm-payment",
                       json={"method": "card"}).json()
    assert paid["payment_id"] == "RCPT-20261203-0003"
    assert paid["paid_at"] == "2026-12-03T10:00:00"
    assert register(payment=None)["payment_id"] is None  # unpaid: no receipt consumed

    clock["now"] = datetime(2026, 12, 4, 8, 0, 0)
    assert register()["payment_id"] == "RCPT-20261204-0001"
    clock["now"] = datetime(2026, 12, 3, 23, 59, 59)  # a late entry for the 3rd continues it
    assert register()["payment_id"] == "RCPT-20261203-0004"


def test_revenue_counts_payments_made_today(
    client: TestClient, register: RegisterFn, db: sqlite3.Connection
) -> None:
    register()  # 600 today
    late = register(payment=None)
    old = register(department="ENT")  # 450, moved to yesterday below
    yesterday = (datetime.now() - timedelta(days=1)).isoformat(timespec="seconds")
    db.execute("UPDATE patients SET paid_at = ? WHERE id = ?", (yesterday, old["id"]))
    # Registered yesterday but paid today counts today.
    db.execute("UPDATE patients SET registered_at = ? WHERE id = ?", (yesterday, late["id"]))
    client.post(f"/api/patients/{late['token']}/confirm-payment", json={"method": "cash"})
    assert book(client, payment={"method": "upi"})["amount_paid"] == 1200  # visit tomorrow

    assert client.get("/api/stats").json()["revenue_today"] == 600 + 600 + 1200


# ---- orders -----------------------------------------------------------------------------------

def test_order_without_keys_503(client: TestClient, register: RegisterFn) -> None:
    response = client.post(
        "/api/payments/order", json={"purpose": "registration", "department": "Cardiology"}
    )
    assert response.status_code == 503
    assert response.json()["detail"] == "Online payments are not configured"
    patient = register(payment=None)
    response = client.post(f"/api/patients/{patient['token']}/confirm-payment",
                           json=online("order_X"))
    assert response.status_code == 503


def test_order_amount_is_server_side(online_client: TestClient, razorpay: FakeRazorpay) -> None:
    body = order(online_client, purpose="registration", department="cardiology", amount=1)
    assert body == {"order_id": "order_T1", "amount": 600, "currency": "INR", "key_id": KEY_ID}

    [request] = razorpay.requests
    assert request.full_url == payment_service.RAZORPAY_ORDERS_URL
    assert json.loads(request.data)["amount"] == 60000  # paise
    expected = base64.b64encode(f"{KEY_ID}:{KEY_SECRET}".encode()).decode()
    assert request.get_header("Authorization") == f"Basic {expected}"


def test_order_validation(online_client: TestClient, razorpay: FakeRazorpay) -> None:
    post = online_client.post
    assert post("/api/payments/order", json={"purpose": "refund"}).status_code == 422
    assert post("/api/payments/order",
                json={"purpose": "registration", "department": "Nope"}).status_code == 400
    assert post("/api/payments/order",
                json={"purpose": "appointment", "appointment_id": 99}).status_code == 404
    assert razorpay.requests == []


def test_order_gateway_unreachable_502(
    online_client: TestClient, monkeypatch: pytest.MonkeyPatch, db_conn: sqlite3.Connection
) -> None:
    def unreachable(request: urllib.request.Request, timeout: float) -> io.BytesIO:
        raise urllib.error.URLError("no route to host")

    monkeypatch.setattr(payment_service.urllib.request, "urlopen", unreachable)
    response = online_client.post(
        "/api/payments/order", json={"purpose": "registration", "department": "ENT"}
    )
    assert response.status_code == 502
    assert db_conn.execute("SELECT COUNT(*) FROM payment_orders").fetchone()[0] == 0


# ---- online verification ----------------------------------------------------------------------

def test_online_registration_payment(online_client: TestClient, razorpay: FakeRazorpay) -> None:
    order_id = order(online_client, purpose="registration", department="Cardiology")["order_id"]
    response = online_client.post(
        "/api/patients/register", json=patient_payload(payment=online(order_id, "pay_OK"))
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["payment_method"] == "online"
    assert body["payment_ref"] == "pay_OK"
    assert body["amount_paid"] == 600
    assert body["payment_id"].startswith("RCPT-")

    # The same order cannot pay twice.
    reused = online_client.post(
        "/api/patients/register", json=patient_payload(payment=online(order_id, "pay_OK"))
    )
    assert reused.status_code == 400
    assert reused.json()["detail"] == "Payment could not be verified"


def test_online_bad_signature_400(online_client: TestClient, razorpay: FakeRazorpay) -> None:
    order_id = order(online_client, purpose="registration", department="Cardiology")["order_id"]
    forged = online(order_id, secret="not-the-secret")
    response = online_client.post("/api/patients/register", json=patient_payload(payment=forged))
    assert response.status_code == 400
    assert response.json()["detail"] == "Payment could not be verified"
    # Nothing was written: the registration rolled back and the order is still usable.
    assert online_client.get("/api/patients").json() == []
    ok = online_client.post("/api/patients/register",
                            json=patient_payload(payment=online(order_id)))
    assert ok.status_code == 201


def test_online_amount_or_target_mismatch_400(
    online_client: TestClient, razorpay: FakeRazorpay, db_conn: sqlite3.Connection
) -> None:
    # An order for Cardiology (600) cannot pay an ENT registration (450).
    order_id = order(online_client, purpose="registration", department="Cardiology")["order_id"]
    response = online_client.post(
        "/api/patients/register",
        json=patient_payload(department="ENT", payment=online(order_id)),
    )
    assert response.status_code == 400

    # An order whose stored amount differs from the fee is refused too.
    db_conn.execute(
        "INSERT INTO payment_orders (order_id, purpose, ref, amount, created_at) "
        "VALUES ('order_CHEAP', 'registration', 'Cardiology', 1, '2026-12-03T10:00:00')"
    )
    response = online_client.post(
        "/api/patients/register", json=patient_payload(payment=online("order_CHEAP"))
    )
    assert response.status_code == 400

    # A validly signed id for an order this server never created is refused.
    response = online_client.post(
        "/api/patients/register", json=patient_payload(payment=online("order_FOREIGN"))
    )
    assert response.status_code == 400


def test_online_appointment_payment(
    online_client: TestClient, razorpay: FakeRazorpay
) -> None:
    appointment = book(online_client)
    body = order(online_client, purpose="appointment", appointment_id=appointment["id"])
    assert body["amount"] == 1200
    response = online_client.post(
        f"/api/appointments/{appointment['id']}/confirm-payment", json=online(body["order_id"])
    )
    assert response.status_code == 200, response.text
    paid = response.json()
    assert paid["status"] == "Confirmed"
    assert paid["payment_method"] == "online"
    assert paid["amount_paid"] == 1200

    response = online_client.post(
        "/api/payments/order", json={"purpose": "appointment", "appointment_id": appointment["id"]}
    )
    assert response.status_code == 409
    assert response.json()["detail"] == "Already paid"


def test_registration_order_cannot_pay_appointment(
    online_client: TestClient, razorpay: FakeRazorpay
) -> None:
    appointment = book(online_client)
    order_id = order(online_client, purpose="registration", department="Cardiology")["order_id"]
    response = online_client.post(
        f"/api/appointments/{appointment['id']}/confirm-payment", json=online(order_id)
    )
    assert response.status_code == 400
