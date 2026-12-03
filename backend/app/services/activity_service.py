"""Server-side audit trail. ``log`` runs inside the caller's transaction.

The acting user is not passed through every service call: the API's auth dependency stores the
signed-in user's full name in :data:`current_actor` (a ContextVar, so it follows the request into
the threadpool that runs sync endpoints) and :func:`log` records it. Outside a request (startup,
seeding) and on public routes it is ``None``.
"""

from __future__ import annotations

import sqlite3
from contextvars import ContextVar
from typing import Any, Final

from app.services.common import now_iso

current_actor: ContextVar[str | None] = ContextVar("current_actor", default=None)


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
    USER_SIGNUP: Final = "user_signup"
    USER_CREATED: Final = "user_created"
    USER_UPDATED: Final = "user_updated"
    BACKUP_DOWNLOADED: Final = "backup_downloaded"
    SETTINGS_CHANGED: Final = "settings_changed"


def log(conn: sqlite3.Connection, type_: str, message: str, token: str | None = None) -> None:
    conn.execute(
        "INSERT INTO activity_log (type, message, token, created_at, actor) VALUES (?, ?, ?, ?, ?)",
        (type_, message, token, now_iso(), current_actor.get()),
    )


def recent(conn: sqlite3.Connection, limit: int = 20) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id, type, message, token, actor, created_at FROM activity_log "
        "ORDER BY id DESC LIMIT ?",
        (limit,),
    )
    return [dict(row) for row in rows]
