"""Helpers shared by services: clock, department lookup, patient row mapping."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime
from typing import Any

from app.core.constants import DEPARTMENTS_BY_NAME, Department, Priority
from app.core.errors import BusinessRuleError, NotFoundError

# Emergency first, then first-come first-served.
PRIORITY_ORDER_SQL = f"CASE priority WHEN '{Priority.EMERGENCY}' THEN 0 ELSE 1 END, id"

_clock_override: ContextVar[datetime | None] = ContextVar("clock_override", default=None)
_DEPARTMENTS_CASEFOLD = {name.casefold(): dept for name, dept in DEPARTMENTS_BY_NAME.items()}


def now() -> datetime:
    """Current local time at seconds precision (overridable with :func:`clock_at`)."""
    return _clock_override.get() or datetime.now().replace(microsecond=0)


def now_iso() -> str:
    return now().isoformat(timespec="seconds")


def today_iso() -> str:
    return now().date().isoformat()


@contextmanager
def clock_at(moment: datetime) -> Iterator[None]:
    """Make service timestamps use ``moment`` (used by the demo seeder to backdate events)."""
    token = _clock_override.set(moment.replace(microsecond=0))
    try:
        yield
    finally:
        _clock_override.reset(token)


def resolve_department(name: str) -> Department:
    """Case-insensitive department lookup; unknown names are a business-rule error (400)."""
    department = _DEPARTMENTS_CASEFOLD.get(name.strip().casefold())
    if department is None:
        raise BusinessRuleError(f"Unknown department: {name}")
    return department


def normalize_token(token: str) -> str:
    return token.strip().upper()


def patient_from_row(row: sqlite3.Row) -> dict[str, Any]:
    patient = dict(row)
    patient.update(queue_position=None, estimated_wait_min=None, estimate_source=None)
    return patient


def fetch_patient(conn: sqlite3.Connection, token: str) -> dict[str, Any]:
    row = conn.execute(
        "SELECT * FROM patients WHERE token = ?", (normalize_token(token),)
    ).fetchone()
    if row is None:
        raise NotFoundError(f"Patient {normalize_token(token)} not found")
    return patient_from_row(row)
