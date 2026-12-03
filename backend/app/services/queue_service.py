"""Department queues: priority order, positions, live wait estimates, call-next, display board."""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from collections.abc import Iterable
from typing import Any

from app.core.constants import DEPARTMENTS, DEPARTMENTS_BY_NAME, Department, PatientStatus
from app.core.errors import InvalidTransitionError, NotFoundError
from app.db.connection import transaction
from app.services import activity_service
from app.services.activity_service import ActivityType
from app.services.common import (
    PRIORITY_ORDER_SQL,
    fetch_patient,
    now,
    now_iso,
    patient_from_row,
    resolve_department,
)
from app.services.doctor_service import doctor_counts
from app.services.prediction_service import EstimateSource, WaitInput, WaitTimePredictor

UP_NEXT_COUNT = 3


def _wait_input(department: Department, position: int, doctors_available: int) -> WaitInput:
    return WaitInput(
        queue_size=position,
        avg_service_time=department.avg_service_time,
        hour_of_day=now().hour,
        doctors_available=max(1, doctors_available),
    )


def _waiting_positions(conn: sqlite3.Connection, departments: Iterable[str]) -> dict[int, int]:
    """``{patient_id: queue_position}`` for every Waiting patient of the given departments."""
    departments = list(departments)
    placeholders = ", ".join("?" * len(departments))
    rows = conn.execute(
        f"SELECT id, department FROM patients WHERE status = ? AND department IN ({placeholders}) "
        f"ORDER BY department, {PRIORITY_ORDER_SQL}",
        (PatientStatus.WAITING, *departments),
    )
    positions: dict[int, int] = {}
    seen: dict[str, int] = defaultdict(int)
    for row in rows:
        seen[row["department"]] += 1
        positions[row["id"]] = seen[row["department"]]
    return positions


def _waiting_inputs(
    conn: sqlite3.Connection, patients: list[dict[str, Any]]
) -> list[tuple[dict[str, Any], WaitInput]]:
    """``(patient, model input)`` for each Waiting patient; ``queue_size`` is their position."""
    waiting = [
        p for p in patients
        if p["status"] == PatientStatus.WAITING and p["department"] in DEPARTMENTS_BY_NAME
    ]
    if not waiting:
        return []
    positions = _waiting_positions(conn, {p["department"] for p in waiting})
    counts = doctor_counts(conn)
    return [
        (p, _wait_input(
            DEPARTMENTS_BY_NAME[p["department"]],
            positions[p["id"]],
            counts.get(p["department"], (0, 0))[1],
        ))
        for p in waiting if p["id"] in positions
    ]


def annotate_waiting(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, patients: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Fill queue_position / estimated_wait_min / estimate_source for Waiting patients in place.

    All estimates are computed with a single model call.
    """
    pairs = _waiting_inputs(conn, patients)
    if not pairs:
        return patients
    estimates, source = predictor.estimate([item for _, item in pairs])
    for (patient, item), estimate in zip(pairs, estimates, strict=True):
        patient.update(
            queue_position=item.queue_size,
            estimated_wait_min=estimate,
            estimate_source=source,
        )
    return patients


def estimate_snapshot(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, patient: dict[str, Any]
) -> tuple[WaitInput, float, EstimateSource]:
    """The live estimate for one Waiting patient together with the model inputs behind it."""
    [(_, item)] = _waiting_inputs(conn, [patient])
    [estimate], source = predictor.estimate([item])
    return item, estimate, source


def get_queue(
    conn: sqlite3.Connection, predictor: WaitTimePredictor, department_name: str
) -> dict[str, Any]:
    department = resolve_department(department_name)

    def fetch(status: str, order_by: str) -> list[dict[str, Any]]:
        rows = conn.execute(
            f"SELECT * FROM patients WHERE department = ? AND status = ? ORDER BY {order_by}",
            (department.name, status),
        )
        return [patient_from_row(row) for row in rows]

    total, available = doctor_counts(conn).get(department.name, (0, 0))
    return {
        "department": department.name,
        "avg_service_time": department.avg_service_time,
        "doctors_available": available,
        "doctors_total": total,
        "waiting": annotate_waiting(
            conn, predictor, fetch(PatientStatus.WAITING, PRIORITY_ORDER_SQL)
        ),
        "called": fetch(PatientStatus.CALLED, "called_at, id"),
        "in_consultation": fetch(PatientStatus.IN_CONSULTATION, "started_at, id"),
    }


def call_next(conn: sqlite3.Connection, department_name: str) -> dict[str, Any]:
    """Move the first Waiting patient (priority order) to Called."""
    department = resolve_department(department_name)
    with transaction(conn):
        row = conn.execute(
            f"SELECT id, token, name FROM patients WHERE department = ? AND status = ? "
            f"ORDER BY {PRIORITY_ORDER_SQL} LIMIT 1",
            (department.name, PatientStatus.WAITING),
        ).fetchone()
        if row is None:
            raise NotFoundError(f"No patients waiting in {department.name}")
        cursor = conn.execute(
            "UPDATE patients SET status = ?, called_at = ? WHERE id = ? AND status = ?",
            (PatientStatus.CALLED, now_iso(), row["id"], PatientStatus.WAITING),
        )
        if cursor.rowcount != 1:
            raise InvalidTransitionError(f"{row['token']} is no longer waiting")
        activity_service.log(
            conn,
            ActivityType.PATIENT_CALLED,
            f"{row['token']} {row['name']} called — {department.name}",
            row["token"],
        )
    return fetch_patient(conn, row["token"])


def department_overview(
    conn: sqlite3.Connection, predictor: WaitTimePredictor
) -> list[dict[str, Any]]:
    """Per configured department: doctor counts, waiting count and the wait for a new patient."""
    counts = doctor_counts(conn)
    waiting = {
        row["department"]: row["n"]
        for row in conn.execute(
            "SELECT department, COUNT(*) AS n FROM patients WHERE status = ? GROUP BY department",
            (PatientStatus.WAITING,),
        )
    }
    inputs = [
        _wait_input(d, waiting.get(d.name, 0) + 1, counts.get(d.name, (0, 0))[1])
        for d in DEPARTMENTS
    ]
    estimates, _ = predictor.estimate(inputs)
    return [
        {
            "name": d.name,
            "consultation_fee": d.consultation_fee,
            "appointment_fee": d.appointment_fee,
            "avg_service_time": d.avg_service_time,
            "doctors_total": counts.get(d.name, (0, 0))[0],
            "doctors_available": counts.get(d.name, (0, 0))[1],
            "waiting": waiting.get(d.name, 0),
            "estimated_wait_new_min": estimate,
        }
        for d, estimate in zip(DEPARTMENTS, estimates, strict=True)
    ]


def display_board(conn: sqlite3.Connection, predictor: WaitTimePredictor) -> dict[str, Any]:
    now_serving: dict[str, list[dict[str, str]]] = defaultdict(list)
    for row in conn.execute(
        "SELECT token, department, status FROM patients WHERE status IN (?, ?) "
        "ORDER BY CASE status WHEN ? THEN 0 ELSE 1 END, "
        "CASE status WHEN ? THEN started_at ELSE called_at END, id",
        (PatientStatus.IN_CONSULTATION, PatientStatus.CALLED,
         PatientStatus.IN_CONSULTATION, PatientStatus.IN_CONSULTATION),
    ):
        now_serving[row["department"]].append({"token": row["token"], "status": row["status"]})

    up_next: dict[str, list[str]] = defaultdict(list)
    for row in conn.execute(
        f"SELECT token, department FROM patients WHERE status = ? "
        f"ORDER BY department, {PRIORITY_ORDER_SQL}",
        (PatientStatus.WAITING,),
    ):
        if len(up_next[row["department"]]) < UP_NEXT_COUNT:
            up_next[row["department"]].append(row["token"])

    return {
        "server_time": now_iso(),
        "departments": [
            {
                "department": d["name"],
                "now_serving": now_serving[d["name"]],
                "up_next": up_next[d["name"]],
                "waiting": d["waiting"],
                "estimated_wait_new_min": d["estimated_wait_new_min"],
            }
            for d in department_overview(conn, predictor)
        ],
    }
