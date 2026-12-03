"""Patient registration, lookup, payment and consultation status transitions."""

from __future__ import annotations

import sqlite3
from typing import Any

from app.core.constants import PatientStatus, Priority
from app.core.errors import BusinessRuleError, InvalidTransitionError, NotFoundError
from app.db.connection import transaction
from app.schemas.common import PaymentConfirm
from app.schemas.patient import PatientCreate
from app.services import activity_service
from app.services.activity_service import ActivityType
from app.services.common import (
    fetch_patient,
    normalize_token,
    now_iso,
    patient_from_row,
    resolve_department,
)
from app.services.prediction_service import WaitTimePredictor
from app.services.queue_service import annotate_waiting


def make_token(patient_id: int) -> str:
    return f"T{patient_id:03d}"


def register(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, data: PatientCreate
) -> dict[str, Any]:
    department = resolve_department(data.department)
    with transaction(conn):
        cursor = conn.execute(
            "INSERT INTO patients (name, age, gender, mobile, place, department, priority, status, "
            "registered_at, payment_id, amount_paid) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (data.name, data.age, data.gender, data.mobile, data.place, department.name,
             data.priority, PatientStatus.WAITING, now_iso(), data.payment_id, data.amount_paid),
        )
        token = make_token(cursor.lastrowid)
        conn.execute("UPDATE patients SET token = ? WHERE id = ?", (token, cursor.lastrowid))
        suffix = " (Emergency)" if data.priority == Priority.EMERGENCY else ""
        activity_service.log(
            conn,
            ActivityType.PATIENT_REGISTERED,
            f"{token} {data.name} registered — {department.name}{suffix}",
            token,
        )
    return get_patient(conn, predictor, token)


def get_patient(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, token: str
) -> dict[str, Any]:
    return annotate_waiting(conn, predictor, [fetch_patient(conn, token)])[0]


def list_patients(
    conn: sqlite3.Connection,
    predictor: WaitTimePredictor,
    department: str | None = None,
    status: str | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if department:
        clauses.append("department = ?")
        params.append(resolve_department(department).name)
    if status:
        if status not in PatientStatus.ALL:
            raise BusinessRuleError(f"Unknown patient status: {status}")
        clauses.append("status = ?")
        params.append(status)
    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(
        f"SELECT * FROM patients {where} ORDER BY id DESC LIMIT ?", (*params, limit)
    )
    return annotate_waiting(conn, predictor, [patient_from_row(row) for row in rows])


def confirm_payment(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, token: str, payment: PaymentConfirm
) -> dict[str, Any]:
    token = normalize_token(token)
    with transaction(conn):
        cursor = conn.execute(
            "UPDATE patients SET payment_id = ?, amount_paid = ? WHERE token = ?",
            (payment.payment_id, payment.amount, token),
        )
        if cursor.rowcount == 0:
            raise NotFoundError(f"Patient {token} not found")
        activity_service.log(
            conn,
            ActivityType.PAYMENT_CONFIRMED,
            f"Payment ₹{payment.amount} confirmed for {token}",
            token,
        )
    return get_patient(conn, predictor, token)


def _transition(
    conn: sqlite3.Connection,
    token: str,
    *,
    from_status: str,
    to_status: str,
    timestamp_column: str,
    activity_type: str,
    action: str,
    outcome: str,
) -> dict[str, Any]:
    """Atomic compare-and-set on status; 404 if the token is unknown, 409 if in the wrong state."""
    token = normalize_token(token)
    with transaction(conn):
        cursor = conn.execute(
            f"UPDATE patients SET status = ?, {timestamp_column} = ? "
            "WHERE token = ? AND status = ?",
            (to_status, now_iso(), token, from_status),
        )
        if cursor.rowcount == 0:
            current = fetch_patient(conn, token)  # raises NotFoundError
            raise InvalidTransitionError(
                f"Cannot {action} for {token}: status is {current['status']}, "
                f"expected {from_status}"
            )
        activity_service.log(conn, activity_type, f"{token} {outcome}", token)
    return fetch_patient(conn, token)


def start_consultation(conn: sqlite3.Connection, token: str) -> dict[str, Any]:
    return _transition(
        conn, token,
        from_status=PatientStatus.CALLED,
        to_status=PatientStatus.IN_CONSULTATION,
        timestamp_column="started_at",
        activity_type=ActivityType.CONSULTATION_STARTED,
        action="start consultation",
        outcome="consultation started",
    )


def complete_consultation(conn: sqlite3.Connection, token: str) -> dict[str, Any]:
    return _transition(
        conn, token,
        from_status=PatientStatus.IN_CONSULTATION,
        to_status=PatientStatus.COMPLETED,
        timestamp_column="completed_at",
        activity_type=ActivityType.CONSULTATION_COMPLETED,
        action="complete consultation",
        outcome="consultation completed",
    )
