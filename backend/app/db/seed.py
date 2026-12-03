"""Default doctors, plus an optional demo dataset for presentations.

Usage (from backend/):
    python -m app.db.seed                 create/migrate the database, seed default doctors
    python -m app.db.seed --demo          also add a realistic demo day (patients, appointments)
                                          and the demo accounts (admin, reception, doctor)
    python -m app.db.seed --demo --reset  delete the database first
"""

from __future__ import annotations

import argparse
import logging
import secrets
import sqlite3
import sys
from datetime import datetime, timedelta
from pathlib import Path

from app.core.config import Settings, get_settings
from app.core.constants import (
    DEFAULT_DOCTORS,
    DEMO_ACCOUNTS,
    PaymentMethod,
    Priority,
    UserStatus,
)
from app.core.security import hash_password
from app.db.connection import connect, transaction
from app.schemas.appointment import AppointmentCreate
from app.schemas.common import CounterPayment
from app.schemas.patient import PatientCreate
from app.services import (
    appointment_service,
    auth_service,
    doctor_service,
    patient_service,
    queue_service,
    user_service,
)
from app.services.common import clock_at
from app.services.prediction_service import WaitTimePredictor


logger = logging.getLogger("mediflow.seed")


def seed_default_doctors(conn: sqlite3.Connection) -> int:
    """Insert the default doctors if the doctors table is empty. Returns rows inserted."""
    if conn.execute("SELECT COUNT(*) FROM doctors").fetchone()[0]:
        return 0
    conn.executemany(
        "INSERT INTO doctors (name, department, qualification, available) VALUES (?, ?, ?, 1)",
        DEFAULT_DOCTORS,
    )
    return len(DEFAULT_DOCTORS)


# name, age, gender, place, department, priority, final stage
DEMO_PATIENTS: tuple[tuple[str, int, str, str, str, str, str], ...] = (
    ("Rahul Verma", 45, "Male", "Pune", "General Medicine", Priority.NORMAL, "completed"),
    ("Anjali Patil", 29, "Female", "Mumbai", "Dermatology", Priority.NORMAL, "completed"),
    ("Suresh Iyer", 62, "Male", "Pune", "Cardiology", Priority.NORMAL, "completed"),
    ("Kavya Reddy", 6, "Female", "Pimpri", "Pediatrics", Priority.NORMAL, "completed"),
    ("Amit Joshi", 38, "Male", "Nashik", "Orthopedics", Priority.NORMAL, "in_consultation"),
    ("Neha Kapoor", 33, "Female", "Pune", "General Medicine", Priority.NORMAL, "in_consultation"),
    ("Vikas Yadav", 51, "Male", "Satara", "ENT", Priority.NORMAL, "called"),
    ("Pooja Nair", 41, "Female", "Thane", "Cardiology", Priority.NORMAL, "waiting"),
    ("Arjun Singh", 27, "Male", "Pune", "Orthopedics", Priority.NORMAL, "waiting"),
    ("Sunita Pawar", 56, "Female", "Kolhapur", "Neurology", Priority.NORMAL, "waiting"),
    ("Rohit Chavan", 34, "Male", "Pune", "General Medicine", Priority.NORMAL, "waiting"),
    ("Meena Pillai", 48, "Female", "Mumbai", "Dermatology", Priority.NORMAL, "waiting"),
    ("Ishaan Bhosale", 4, "Male", "Pune", "Pediatrics", Priority.NORMAL, "waiting"),
    ("Lakshmi Menon", 67, "Female", "Pune", "Cardiology", Priority.EMERGENCY, "waiting"),
)

# Minutes after registration at which each step happens, per final stage.
STAGE_STEPS: dict[str, tuple[tuple[str, int], ...]] = {
    "waiting": (),
    "called": (("call", 8),),
    "in_consultation": (("call", 10), ("start", 14)),
    "completed": (("call", 12), ("start", 15), ("complete", 27)),
}

UNAVAILABLE_DOCTOR = DEFAULT_DOCTORS[3][0]  # one cardiologist off duty, for a realistic board


def _demo_window(current: datetime) -> tuple[datetime, datetime]:
    """Morning window ending now (or 12:30): 08:30 onwards when possible, else the last 4 h."""
    end = min(current, current.replace(hour=12, minute=30, second=0, microsecond=0))
    start = end.replace(hour=8, minute=30, second=0)
    if end - start < timedelta(hours=1, minutes=30):
        start = end - timedelta(hours=4)
    return start, end


def _demo_payment(method: str) -> CounterPayment:
    """A desk payment; UPI payments carry a UTR reference like real ones."""
    reference = f"UTR {secrets.randbelow(10**12):012d}" if method == PaymentMethod.UPI else None
    return CounterPayment(method=method, reference=reference)


def seed_demo(conn: sqlite3.Connection, predictor: WaitTimePredictor) -> None:
    """Simulate a morning at the front desk through the service layer.

    Registrations store the ticket estimate (model if ``predictor`` has one, else the heuristic),
    so the live-accuracy card has real numbers for the patients who were called.
    """
    start, end = _demo_window(datetime.now().replace(microsecond=0))
    step = (end - timedelta(minutes=10) - start) / len(DEMO_PATIENTS)

    with clock_at(start):
        doctor = next(
            d for d in doctor_service.list_doctors(conn) if d["name"] == UNAVAILABLE_DOCTOR
        )
        doctor_service.set_availability(conn, doctor["id"], False)

    events: list[tuple[datetime, int, int, str]] = []
    for index, (*_, stage) in enumerate(DEMO_PATIENTS):
        registered = start + step * index
        events.append((registered, index, 0, "register"))
        for order, (action, minutes) in enumerate(STAGE_STEPS[stage], start=1):
            events.append((min(registered + timedelta(minutes=minutes), end), index, order, action))
    events.sort()

    tokens: dict[int, str] = {}
    for moment, index, _, action in events:
        name, age, gender, place, department, priority, _ = DEMO_PATIENTS[index]
        with clock_at(moment):
            if action == "register":
                patient_service.register(conn, predictor, PatientCreate(
                    name=name, age=age, gender=gender, mobile=f"98{secrets.randbelow(10**8):08d}",
                    place=place, department=department, priority=priority,
                    payment=_demo_payment(PaymentMethod.COUNTER[index % 3]),  # cash/UPI/card
                ))
            elif action == "call":
                tokens[index] = queue_service.call_next(conn, department)["token"]
            elif action == "start":
                patient_service.start_consultation(conn, tokens[index])
            else:
                patient_service.complete_consultation(conn, tokens[index])

    today = end.date()
    tomorrow = today + timedelta(days=1)
    appointments = (
        ("Karan Malhotra", "Cardiology", today, "15:30", "Follow-up after ECG", PaymentMethod.CARD),
        ("Divya Sharma", "Orthopedics", today, "17:00", "Knee pain review", None),
        ("Manoj Gaikwad", "General Medicine", tomorrow, "10:30", "Fever and cough", None),
        ("Ritu Agarwal", "Neurology", tomorrow, "11:00", "Migraine review", PaymentMethod.UPI),
    )
    with clock_at(end):
        for patient_name, department, date, time, reason, method in appointments:
            appointment_service.create_appointment(conn, AppointmentCreate(
                patient_name=patient_name, mobile=f"97{secrets.randbelow(10**8):08d}",
                department=department, date=date, time=time, reason=reason,
                payment=_demo_payment(method) if method else None,
            ))


def create_demo_accounts(conn: sqlite3.Connection) -> int:
    """Add the demo accounts that do not exist yet. Returns accounts created."""
    created = 0
    for username, password, full_name, role, department in DEMO_ACCOUNTS:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            continue
        password_hash = hash_password(password)
        with transaction(conn):
            user_service.insert_user(
                conn, username=username, full_name=full_name, password_hash=password_hash,
                role=role, department=department, status=UserStatus.ACTIVE,
                must_change_password=False,
            )
        created += 1
    return created


def bootstrap(settings: Settings, predictor: WaitTimePredictor) -> None:
    """Startup data. ``DEMO_MODE`` on an empty database: demo day + demo accounts. Then, if there
    are still no users and ``MEDIFLOW_ADMIN_PASSWORD`` is set, create that admin (skips setup)."""
    conn = connect(settings.db_path)
    try:
        empty = not user_service.count_users(conn) and not conn.execute(
            "SELECT COUNT(*) FROM patients"
        ).fetchone()[0]
        if settings.demo_mode and empty:
            seed_demo(conn, predictor)
            create_demo_accounts(conn)
            logger.warning("DEMO_MODE: demo data and demo accounts with public passwords created")
        auth_service.ensure_env_admin(conn, settings)
    finally:
        conn.close()


def _delete_database(db_path: Path) -> None:
    for suffix in ("", "-wal", "-shm"):
        db_path.with_name(db_path.name + suffix).unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    from app.db.schema import init_database  # schema imports this module


    parser = argparse.ArgumentParser(description="Initialise the MediFlow database.")
    parser.add_argument("--demo", action="store_true", help="insert a demo dataset")
    parser.add_argument("--reset", action="store_true", help="delete the database first")
    args = parser.parse_args(argv)

    settings = get_settings()
    db_path = settings.db_path
    if args.reset:
        _delete_database(db_path)
        print(f"Deleted {db_path}")
    init_database(db_path)
    print(f"Database ready at {db_path}")

    if args.demo:
        conn = connect(db_path)
        try:
            if conn.execute("SELECT COUNT(*) FROM patients").fetchone()[0]:
                print("Database already has patients; re-run with --reset to load the demo.")
                return 1
            seed_demo(conn, WaitTimePredictor.from_files(
                settings.model_path, settings.model_meta_path
            ))
            accounts = create_demo_accounts(conn)
            print(f"Demo data loaded: {len(DEMO_PATIENTS)} patients, 4 appointments, "
                  f"{accounts} demo accounts.")
        finally:
            conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
