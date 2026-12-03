"""Server-side audit trail. ``log`` runs inside the caller's transaction."""

from __future__ import annotations

import sqlite3
from typing import Any, Final

from app.services.common import now_iso


class ActivityType:
    PATIENT_REGISTERED: Final = "patient_registered"
    PATIENT_CALLED: Final = "patient_called"
    CONSULTATION_STARTED: Final = "consultation_started"
    CONSULTATION_COMPLETED: Final = "consultation_completed"
    PAYMENT_CONFIRMED: Final = "payment_confirmed"
    APPOINTMENT_BOOKED: Final = "appointment_booked"
    APPOINTMENT_STATUS: Final = "appointment_status"
    DOCTOR_ADDED: Final = "doctor_added"
    DOCTOR_AVAILABILITY: Final = "doctor_availability"


def log(conn: sqlite3.Connection, type_: str, message: str, token: str | None = None) -> None:
    conn.execute(
        "INSERT INTO activity_log (type, message, token, created_at) VALUES (?, ?, ?, ?)",
        (type_, message, token, now_iso()),
    )


def recent(conn: sqlite3.Connection, limit: int = 20) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id, type, message, token, created_at FROM activity_log ORDER BY id DESC LIMIT ?",
        (limit,),
    )
    return [dict(row) for row in rows]
