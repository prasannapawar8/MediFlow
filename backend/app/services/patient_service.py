"""Patient registration, lookup, payment and consultation status transitions."""

from __future__ import annotations

import sqlite3
from typing import Any

from app.core.constants import PatientStatus, Priority
from app.core.errors import BusinessRuleError, InvalidTransitionError
from app.db.connection import transaction
from app.schemas.common import Payment
from app.schemas.patient import PatientCreate
from app.services import activity_service, payment_service
from app.services.activity_service import ActivityType
from app.services.common import (
    fetch_patient,
    normalize_token,
    now_iso,
    patient_from_row,
    resolve_department,
)
from app.services.payment_service import Purpose, RazorpayConfig, RecordedPayment
from app.services.prediction_service import WaitTimePredictor
from app.services.queue_service import annotate_waiting, estimate_snapshot


def make_token(patient_id: int) -> str:
    return f"T{patient_id:03d}"


def _store_payment(
    conn: sqlite3.Connection, patient_id: int, record: RecordedPayment
) -> None:
    sets, values = payment_service.assignments(record)
    conn.execute(f"UPDATE patients SET {sets} WHERE id = ?", (*values, patient_id))


def _store_estimate_snapshot(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, patient_id: int, token: str
) -> None:
    """Keep the estimate printed on the ticket and its model inputs (accuracy + retraining)."""
    item, estimate, source = estimate_snapshot(conn, predictor, fetch_patient(conn, token))
    conn.execute(
        "UPDATE patients SET estimate_at_registration_min = ?, "
        "estimate_source_at_registration = ?, est_queue_size = ?, est_avg_service_time = ?, "
        "est_hour = ?, est_doctors_available = ? WHERE id = ?",
        (estimate, source, item.queue_size, item.avg_service_time, item.hour_of_day,
         item.doctors_available, patient_id),
    )


def register(
    conn: sqlite3.Connection,
    predictor: WaitTimePredictor,
    data: PatientCreate,
    razorpay: RazorpayConfig = RazorpayConfig(),
) -> dict[str, Any]:
    """Register a Waiting patient; an optional payment is charged the consultation fee."""
    department = resolve_department(data.department)
    with transaction(conn):
        cursor = conn.execute(
            "INSERT INTO patients (name, age, gender, mobile, place, department, priority, status, "
            "registered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (data.name, data.age, data.gender, data.mobile, data.place, department.name,
             data.priority, PatientStatus.WAITING, now_iso()),
        )
        patient_id = cursor.lastrowid
        token = make_token(patient_id)
        conn.execute("UPDATE patients SET token = ? WHERE id = ?", (token, patient_id))
        _store_estimate_snapshot(conn, predictor, patient_id, token)
        if data.payment is not None:
            _store_payment(conn, patient_id, payment_service.record_payment(
                conn, data.payment, purpose=Purpose.REGISTRATION, ref=department.name,
                amount=department.consultation_fee, razorpay=razorpay,
            ))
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
    conn: sqlite3.Connection,
    predictor: WaitTimePredictor,
    token: str,
    payment: Payment,
    razorpay: RazorpayConfig = RazorpayConfig(),
) -> dict[str, Any]:
    """Record a later payment of the consultation fee; 409 if the patient has already paid."""
    token = normalize_token(token)
    with transaction(conn):
        patient = fetch_patient(conn, token)  # 404 for an unknown token
        if patient["payment_id"]:
            raise InvalidTransitionError("Already paid")
        department = resolve_department(patient["department"])
        record = payment_service.record_payment(
            conn, payment, purpose=Purpose.REGISTRATION, ref=department.name,
            amount=department.consultation_fee, razorpay=razorpay,
        )
        _store_payment(conn, patient["id"], record)
        activity_service.log(
            conn,
            ActivityType.PAYMENT_CONFIRMED,
            f"Payment ₹{record.amount} ({record.method}) received for {token} "
            f"— {record.receipt}",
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
