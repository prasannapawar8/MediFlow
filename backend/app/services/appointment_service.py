from __future__ import annotations

import datetime as dt
import sqlite3
from typing import Any

from app.core.constants import AppointmentStatus
from app.core.errors import BusinessRuleError, InvalidTransitionError, NotFoundError
from app.db.connection import transaction
from app.schemas.appointment import AppointmentCreate
from app.schemas.common import OnlinePayment, Payment
from app.services import activity_service, payment_service
from app.services.activity_service import ActivityType
from app.services.common import now, now_iso, resolve_department
from app.services.payment_service import Purpose, RazorpayConfig, RecordedPayment

_SELECT = (
    "SELECT a.id, a.patient_name, a.mobile, a.department, a.doctor_id, d.name AS doctor_name, "
    "a.date, a.time, a.reason, a.status, a.fee, a.payment_id, a.amount_paid, a.payment_method, "
    "a.payment_ref, a.paid_at, a.created_at "
    "FROM appointments a LEFT JOIN doctors d ON d.id = a.doctor_id"
)


def get_appointment(conn: sqlite3.Connection, appointment_id: int) -> dict[str, Any]:
    row = conn.execute(f"{_SELECT} WHERE a.id = ?", (appointment_id,)).fetchone()
    if row is None:
        raise NotFoundError(f"Appointment {appointment_id} not found")
    return dict(row)


def slot_label(date: str | dt.date, time: str) -> str:
    """Human-readable slot, e.g. "4 Dec, 11:00 AM" (used in messages shown to staff)."""
    day = dt.date.fromisoformat(date) if isinstance(date, str) else date
    hour, minute = (int(part) for part in time.split(":"))
    clock = dt.time(hour, minute).strftime("%I:%M %p").lstrip("0")
    return f"{day.day} {day:%b}, {clock}"


def _slot_taken_sql(doctor_ref: str) -> str:
    """SQL fragment: does doctor ``doctor_ref`` already hold a live booking at (date, time)?"""
    return (
        f"SELECT 1 FROM appointments WHERE doctor_id = {doctor_ref} AND date = ? AND time = ? "
        f"AND status != '{AppointmentStatus.CANCELLED}'"
    )


def _pick_doctor(
    conn: sqlite3.Connection, department: str, doctor_id: int | None, date: str, time: str
) -> sqlite3.Row:
    if doctor_id is not None:
        doctor = conn.execute(
            "SELECT id, name, department FROM doctors WHERE id = ?", (doctor_id,)
        ).fetchone()
        if doctor is None:
            raise BusinessRuleError(f"Doctor {doctor_id} does not exist")
        if doctor["department"] != department:
            raise BusinessRuleError(f"{doctor['name']} does not work in {department}")
        return doctor
    # Prefer a doctor who is free at that slot, then one on duty, then the lowest id.
    doctor = conn.execute(
        f"SELECT d.id, d.name, d.department, EXISTS({_slot_taken_sql("d.id")}) AS booked "
        "FROM doctors d WHERE d.department = ? ORDER BY booked, d.available DESC, d.id LIMIT 1",
        (date, time, department),
    ).fetchone()
    if doctor is None:
        raise BusinessRuleError(f"No doctors in {department}")
    if doctor["booked"]:
        raise BusinessRuleError(f"All {department} doctors are booked at {slot_label(date, time)}")
    return doctor


def _ensure_slot_free(conn: sqlite3.Connection, doctor: sqlite3.Row, date: str, time: str) -> None:
    clash = conn.execute(_slot_taken_sql("?"), (doctor["id"], date, time)).fetchone()
    if clash:
        raise BusinessRuleError(f"{doctor['name']} already has an appointment at {slot_label(date, time)}")


def _store_payment(
    conn: sqlite3.Connection, appointment_id: int, record: RecordedPayment
) -> None:
    sets, values = payment_service.assignments(record)
    conn.execute(
        f"UPDATE appointments SET {sets}, status = ? WHERE id = ?",
        (*values, AppointmentStatus.CONFIRMED, appointment_id),
    )


def create_appointment(conn: sqlite3.Connection, data: AppointmentCreate) -> dict[str, Any]:
    """Book a slot; a counter payment (charged the appointment fee) makes it Confirmed."""
    department = resolve_department(data.department)
    current = now()
    if data.date < current.date():
        raise BusinessRuleError("Appointment date cannot be in the past")
    if data.date == current.date() and data.time < current.strftime("%H:%M"):
        raise BusinessRuleError("Appointment time has already passed today")
    if isinstance(data.payment, OnlinePayment):
        # A Razorpay order is created for an existing appointment, so it cannot exist yet.
        raise BusinessRuleError("Book the appointment first, then pay online")
    date_iso = data.date.isoformat()
    with transaction(conn):
        doctor = _pick_doctor(conn, department.name, data.doctor_id, date_iso, data.time)
        _ensure_slot_free(conn, doctor, date_iso, data.time)
        cursor = conn.execute(
            "INSERT INTO appointments (patient_name, mobile, department, doctor_id, date, time, "
            "reason, status, fee, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (data.patient_name, data.mobile, department.name, doctor["id"], date_iso, data.time,
             data.reason or None, AppointmentStatus.SCHEDULED, department.appointment_fee,
             now_iso()),
        )
        if data.payment is not None:
            _store_payment(conn, cursor.lastrowid, payment_service.record_payment(
                conn, data.payment, purpose=Purpose.APPOINTMENT, ref=str(cursor.lastrowid),
                amount=department.appointment_fee,
            ))
        activity_service.log(
            conn,
            ActivityType.APPOINTMENT_BOOKED,
            f"Appointment #{cursor.lastrowid} booked — {data.patient_name} "
            f"with {doctor['name']}, "
            f"{slot_label(data.date, data.time)}",
        )
    return get_appointment(conn, cursor.lastrowid)


def list_appointments(
    conn: sqlite3.Connection,
    department: str | None = None,
    date: dt.date | None = None,
    status: str | None = None,
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []
    if department:
        clauses.append("a.department = ?")
        params.append(resolve_department(department).name)
    if date:
        clauses.append("a.date = ?")
        params.append(date.isoformat())
    if status:
        _check_status(status)
        clauses.append("a.status = ?")
        params.append(status)
    where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
    rows = conn.execute(f"{_SELECT}{where} ORDER BY a.date, a.time, a.id", params)
    return [dict(row) for row in rows]


def _check_status(status: str) -> None:
    if status not in AppointmentStatus.ALL:
        allowed = ", ".join(AppointmentStatus.ALL)
        raise BusinessRuleError(f"Invalid appointment status '{status}'. Allowed: {allowed}")


def update_status(conn: sqlite3.Connection, appointment_id: int, status: str) -> dict[str, Any]:
    _check_status(status)
    with transaction(conn):
        cursor = conn.execute(
            "UPDATE appointments SET status = ? WHERE id = ?", (status, appointment_id)
        )
        if cursor.rowcount == 0:
            raise NotFoundError(f"Appointment {appointment_id} not found")
        activity_service.log(
            conn, ActivityType.APPOINTMENT_STATUS, f"Appointment #{appointment_id} marked {status}"
        )
    return get_appointment(conn, appointment_id)


def confirm_payment(
    conn: sqlite3.Connection,
    appointment_id: int,
    payment: Payment,
    razorpay: RazorpayConfig = RazorpayConfig(),
) -> dict[str, Any]:
    """Record payment of the appointment fee and confirm it; 409 if already paid."""
    with transaction(conn):
        appointment = get_appointment(conn, appointment_id)  # 404 for an unknown id
        if appointment["payment_id"]:
            raise InvalidTransitionError("Already paid")
        amount = payment_service.appointment_amount(appointment["fee"], appointment["department"])
        record = payment_service.record_payment(
            conn, payment, purpose=Purpose.APPOINTMENT, ref=str(appointment_id), amount=amount,
            razorpay=razorpay,
        )
        _store_payment(conn, appointment_id, record)
        activity_service.log(
            conn,
            ActivityType.PAYMENT_CONFIRMED,
            f"Payment ₹{record.amount} ({record.method}) received for appointment "
            f"#{appointment_id} — {record.receipt}",
        )
    return get_appointment(conn, appointment_id)
