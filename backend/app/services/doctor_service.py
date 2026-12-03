from __future__ import annotations

import sqlite3
from typing import Any

from app.core.errors import NotFoundError
from app.db.connection import transaction
from app.schemas.doctor import DoctorCreate
from app.services import activity_service
from app.services.activity_service import ActivityType
from app.services.common import resolve_department


def _doctor_from_row(row: sqlite3.Row) -> dict[str, Any]:
    doctor = dict(row)
    doctor["available"] = bool(doctor["available"])
    return doctor


def get_doctor(conn: sqlite3.Connection, doctor_id: int) -> dict[str, Any]:
    row = conn.execute(
        "SELECT id, name, department, qualification, available FROM doctors WHERE id = ?",
        (doctor_id,),
    ).fetchone()
    if row is None:
        raise NotFoundError(f"Doctor {doctor_id} not found")
    return _doctor_from_row(row)


def list_doctors(conn: sqlite3.Connection, department: str | None = None) -> list[dict[str, Any]]:
    sql = "SELECT id, name, department, qualification, available FROM doctors"
    params: tuple[Any, ...] = ()
    if department:
        sql += " WHERE department = ?"
        params = (resolve_department(department).name,)
    return [_doctor_from_row(row) for row in conn.execute(sql + " ORDER BY id", params)]


def doctor_counts(conn: sqlite3.Connection) -> dict[str, tuple[int, int]]:
    """``{department: (total, available)}`` for departments that have doctors."""
    rows = conn.execute(
        "SELECT department, COUNT(*) AS total, COALESCE(SUM(available != 0), 0) AS available "
        "FROM doctors GROUP BY department"
    )
    return {row["department"]: (row["total"], row["available"]) for row in rows}


def create_doctor(conn: sqlite3.Connection, data: DoctorCreate) -> dict[str, Any]:
    department = resolve_department(data.department)
    with transaction(conn):
        cursor = conn.execute(
            "INSERT INTO doctors (name, department, qualification, available) VALUES (?, ?, ?, 1)",
            (data.name, department.name, data.qualification),
        )
        activity_service.log(
            conn, ActivityType.DOCTOR_ADDED, f"{data.name} added — {department.name}"
        )
    return get_doctor(conn, cursor.lastrowid)


def set_availability(conn: sqlite3.Connection, doctor_id: int, available: bool) -> dict[str, Any]:
    with transaction(conn):
        cursor = conn.execute(
            "UPDATE doctors SET available = ? WHERE id = ?", (int(available), doctor_id)
        )
        if cursor.rowcount == 0:
            raise NotFoundError(f"Doctor {doctor_id} not found")
        doctor = get_doctor(conn, doctor_id)
        state = "available" if available else "unavailable"
        activity_service.log(
            conn, ActivityType.DOCTOR_AVAILABILITY, f"{doctor['name']} marked {state}"
        )
    return doctor
