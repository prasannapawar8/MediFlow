"""Payments: server-decided amounts, daily receipt numbers and verified Razorpay orders.

The client never sends an amount. Callers pass the fee they charge (consultation fee for a
registration, appointment fee for an appointment) and :func:`record_payment` turns a Payment
object into the columns to store. It must run inside the caller's write transaction
(``BEGIN IMMEDIATE``), which makes receipt numbering and single use of an order race-free.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import sqlite3
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Final

from app.core.config import Settings
from app.core.constants import AppointmentStatus
from app.core.errors import (
    BadGatewayError,
    BusinessRuleError,
    InvalidTransitionError,
    NotFoundError,
    ServiceUnavailableError,
)
from app.db.connection import transaction
from app.schemas.common import OnlinePayment, Payment
from app.schemas.payment import OrderCreate, RegistrationOrder
from app.services.common import now, now_iso, resolve_department

logger = logging.getLogger(__name__)

RAZORPAY_ORDERS_URL: Final = "https://api.razorpay.com/v1/orders"
RAZORPAY_TIMEOUT_S: Final = 10
CURRENCY: Final = "INR"
NOT_CONFIGURED: Final = "Online payments are not configured"
NOT_VERIFIED: Final = "Payment could not be verified"
GATEWAY_DOWN: Final = "Could not reach Razorpay — try again or take the payment at the counter"


class Purpose:
    REGISTRATION: Final = "registration"
    APPOINTMENT: Final = "appointment"


@dataclass(frozen=True, slots=True)
class RazorpayConfig:
    key_id: str = ""
    key_secret: str = ""

    @property
    def configured(self) -> bool:
        return bool(self.key_id and self.key_secret)

    @classmethod
    def from_settings(cls, settings: Settings) -> RazorpayConfig:
        return cls(settings.razorpay_key_id, settings.razorpay_key_secret)


@dataclass(frozen=True, slots=True)
class RecordedPayment:
    receipt: str
    amount: int
    method: str
    reference: str | None
    paid_at: str

    def columns(self) -> dict[str, Any]:
        """Column → value for the patients / appointments payment columns."""
        return {
            "payment_id": self.receipt,
            "amount_paid": self.amount,
            "payment_method": self.method,
            "payment_ref": self.reference,
            "paid_at": self.paid_at,
        }


def assignments(record: RecordedPayment) -> tuple[str, tuple[Any, ...]]:
    """``("payment_id = ?, …", values)`` for an UPDATE storing ``record``."""
    columns = record.columns()
    return ", ".join(f"{name} = ?" for name in columns), tuple(columns.values())


def signature(order_id: str, payment_id: str, key_secret: str) -> str:
    """Razorpay checkout signature: hex HMAC-SHA256 of ``order_id|payment_id``."""
    message = f"{order_id}|{payment_id}".encode()
    return hmac.new(key_secret.encode(), message, hashlib.sha256).hexdigest()


def _next_receipt(conn: sqlite3.Connection, moment: datetime) -> str:
    """``RCPT-YYYYMMDD-NNNN``, sequential per day across patients and appointments."""
    prefix = f"RCPT-{moment:%Y%m%d}-"
    day = moment.date().isoformat()
    window = (f"{day}T00:00:00", f"{day}T23:59:59", f"{prefix}%")
    last = conn.execute(
        "SELECT MAX(n) FROM ("
        f"  SELECT CAST(substr(payment_id, {len(prefix) + 1}) AS INTEGER) AS n FROM patients"
        "   WHERE paid_at BETWEEN ? AND ? AND payment_id LIKE ?"
        "  UNION ALL"
        f"  SELECT CAST(substr(payment_id, {len(prefix) + 1}) AS INTEGER) FROM appointments"
        "   WHERE paid_at BETWEEN ? AND ? AND payment_id LIKE ?"
        ")",
        window * 2,
    ).fetchone()[0]
    return f"{prefix}{(last or 0) + 1:04d}"


def _use_order(
    conn: sqlite3.Connection,
    razorpay: RazorpayConfig,
    payment: OnlinePayment,
    *,
    purpose: str,
    ref: str,
    amount: int,
) -> None:
    """Check the signature, then mark the matching unused order as used (400 otherwise)."""
    if not razorpay.configured:
        raise ServiceUnavailableError(NOT_CONFIGURED)
    expected = signature(payment.razorpay_order_id, payment.razorpay_payment_id,
                         razorpay.key_secret)
    if not hmac.compare_digest(expected.encode(), payment.razorpay_signature.lower().encode()):
        raise BusinessRuleError(NOT_VERIFIED)
    cursor = conn.execute(
        "UPDATE payment_orders SET used_at = ? WHERE order_id = ? AND used_at IS NULL "
        "AND purpose = ? AND ref = ? AND amount = ?",
        (now_iso(), payment.razorpay_order_id, purpose, ref, amount),
    )
    if cursor.rowcount != 1:
        raise BusinessRuleError(NOT_VERIFIED)


def record_payment(
    conn: sqlite3.Connection,
    payment: Payment,
    *,
    purpose: str,
    ref: str,
    amount: int,
    razorpay: RazorpayConfig = RazorpayConfig(),
) -> RecordedPayment:
    """Verify (online) and number a payment of ``amount`` for ``purpose``/``ref``.

    Runs inside the caller's transaction; nothing is written except marking an online order used.
    """
    if isinstance(payment, OnlinePayment):
        _use_order(conn, razorpay, payment, purpose=purpose, ref=ref, amount=amount)
        reference = payment.razorpay_payment_id
    else:
        reference = payment.reference
    moment = now()
    return RecordedPayment(
        receipt=_next_receipt(conn, moment),
        amount=amount,
        method=payment.method,
        reference=reference,
        paid_at=moment.isoformat(timespec="seconds"),
    )


def appointment_amount(fee: int | None, department: str) -> int:
    """What an appointment costs: its stored fee (older rows without one: the department fee)."""
    return fee or resolve_department(department).appointment_fee


def _order_target(conn: sqlite3.Connection, data: OrderCreate) -> tuple[str, str, int]:
    """``(purpose, ref, amount)`` the order pays for; the amount is decided here."""
    if isinstance(data, RegistrationOrder):
        department = resolve_department(data.department)
        return Purpose.REGISTRATION, department.name, department.consultation_fee
    row = conn.execute(
        "SELECT department, fee, payment_id, status FROM appointments WHERE id = ?",
        (data.appointment_id,),
    ).fetchone()
    if row is None:
        raise NotFoundError(f"Appointment {data.appointment_id} not found")
    if row["payment_id"]:
        raise InvalidTransitionError("Already paid")
    if row["status"] == AppointmentStatus.CANCELLED:
        raise BusinessRuleError(f"Appointment {data.appointment_id} is cancelled")
    return (Purpose.APPOINTMENT, str(data.appointment_id),
            appointment_amount(row["fee"], row["department"]))


def _create_razorpay_order(razorpay: RazorpayConfig, amount: int, receipt: str) -> str:
    """POST /v1/orders (amount in paise); returns the order id. 502 on any gateway failure."""
    credentials = base64.b64encode(f"{razorpay.key_id}:{razorpay.key_secret}".encode()).decode()
    request = urllib.request.Request(
        RAZORPAY_ORDERS_URL,
        data=json.dumps({"amount": amount * 100, "currency": CURRENCY,
                         "receipt": receipt[:40]}).encode(),
        headers={"Authorization": f"Basic {credentials}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=RAZORPAY_TIMEOUT_S) as response:
            payload = json.load(response)
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:  # HTTPError is a URLError
        logger.warning("Razorpay order creation failed: %s", exc)
        raise BadGatewayError(GATEWAY_DOWN) from exc
    order_id = payload.get("id") if isinstance(payload, dict) else None
    if not isinstance(order_id, str) or not order_id:
        logger.warning("Razorpay returned no order id: %r", payload)
        raise BadGatewayError(GATEWAY_DOWN)
    return order_id


def create_order(
    conn: sqlite3.Connection, razorpay: RazorpayConfig, data: OrderCreate
) -> dict[str, Any]:
    """Create a Razorpay order for the server-computed fee and remember it for verification."""
    if not razorpay.configured:
        raise ServiceUnavailableError(NOT_CONFIGURED)
    purpose, ref, amount = _order_target(conn, data)
    # The gateway call stays outside the write transaction so it never holds the lock.
    order_id = _create_razorpay_order(razorpay, amount, f"{purpose}-{ref}")
    with transaction(conn):
        conn.execute(
            "INSERT INTO payment_orders (order_id, purpose, ref, amount, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (order_id, purpose, ref, amount, now_iso()),
        )
    return {"order_id": order_id, "amount": amount, "currency": CURRENCY,
            "key_id": razorpay.key_id}
