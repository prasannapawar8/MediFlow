"""Dashboard statistics for today (local date)."""

from __future__ import annotations

import sqlite3
from datetime import datetime
from statistics import fmean
from typing import Any

from app.core.constants import DEPARTMENTS, AppointmentStatus, PatientStatus
from app.services.common import today_iso
from app.services.doctor_service import doctor_counts

HOURS = range(8, 21)  # 08:00–20:59, the dashboard chart window


def _scalar(conn: sqlite3.Connection, sql: str, params: tuple[Any, ...] = ()) -> int:
    return conn.execute(sql, params).fetchone()[0] or 0


def _avg_wait_today(conn: sqlite3.Connection, today: str) -> float | None:
    rows = conn.execute(
        "SELECT registered_at, called_at FROM patients "
        "WHERE substr(called_at, 1, 10) = ? AND registered_at IS NOT NULL",
        (today,),
    )
    waits = [
        (datetime.fromisoformat(r["called_at"]) - datetime.fromisoformat(r["registered_at"]))
        .total_seconds() / 60
        for r in rows
    ]
    return round(fmean(waits), 1) if waits else None


def get_stats(conn: sqlite3.Connection) -> dict[str, Any]:
    today = today_iso()
    status_counts = {
        row["status"]: row["n"]
        for row in conn.execute("SELECT status, COUNT(*) AS n FROM patients GROUP BY status")
    }
    by_department = {
        (row["department"], row["status"]): row["n"]
        for row in conn.execute(
            "SELECT department, status, COUNT(*) AS n FROM patients "
            "WHERE status IN (?, ?) GROUP BY department, status",
            (PatientStatus.WAITING, PatientStatus.IN_CONSULTATION),
        )
    }
    hourly = {
        row["hour"]: row["n"]
        for row in conn.execute(
            "SELECT CAST(substr(registered_at, 12, 2) AS INTEGER) AS hour, COUNT(*) AS n "
            "FROM patients WHERE substr(registered_at, 1, 10) = ? GROUP BY hour",
            (today,),
        )
    }
    counts = doctor_counts(conn).values()
    revenue = _scalar(
        conn,
        "SELECT COALESCE(SUM(amount_paid), 0) FROM patients WHERE substr(registered_at, 1, 10) = ?",
        (today,),
    ) + _scalar(
        conn,
        "SELECT COALESCE(SUM(amount_paid), 0) FROM appointments "
        "WHERE substr(created_at, 1, 10) = ?",
        (today,),
    )
    return {
        "waiting": status_counts.get(PatientStatus.WAITING, 0),
        "called": status_counts.get(PatientStatus.CALLED, 0),
        "in_consultation": status_counts.get(PatientStatus.IN_CONSULTATION, 0),
        "completed_today": _scalar(
            conn, "SELECT COUNT(*) FROM patients WHERE substr(completed_at, 1, 10) = ?", (today,)
        ),
        "registered_today": sum(hourly.values()),
        "appointments_today": _scalar(
            conn,
            "SELECT COUNT(*) FROM appointments WHERE date = ? AND status != ?",
            (today, AppointmentStatus.CANCELLED),
        ),
        "revenue_today": revenue,
        "avg_wait_today_min": _avg_wait_today(conn, today),
        "doctors_available": sum(available for _, available in counts),
        "doctors_total": sum(total for total, _ in counts),
        "by_department": [
            {
                "department": d.name,
                "waiting": by_department.get((d.name, PatientStatus.WAITING), 0),
                "in_consultation": by_department.get((d.name, PatientStatus.IN_CONSULTATION), 0),
            }
            for d in DEPARTMENTS
        ],
        "hourly_registrations": [{"hour": h, "count": hourly.get(h, 0)} for h in HOURS],
    }
