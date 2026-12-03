"""Default doctors, plus an optional demo dataset for presentations.

Usage (from backend/):
    python -m app.db.seed                 create/migrate the database, seed default doctors
    python -m app.db.seed --demo          also add the demo dataset (app/db/demo.py: a week of OPD
                                          days, today's live queue, appointments, staff) and the
                                          demo accounts (admin, reception, doctor)
    python -m app.db.seed --demo --reset  delete the database first
"""

from __future__ import annotations

import argparse
import logging
import sqlite3
import sys
from pathlib import Path

from app.core.config import Settings, get_settings
from app.core.constants import (
    DEFAULT_DOCTORS,
    DEMO_ACCOUNTS,
    UserStatus,
)
from app.core.security import hash_password
from app.db.connection import connect, transaction
from app.db.demo import seed_demo
from app.services import auth_service, user_service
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
            create_demo_accounts(conn)  # first, so the three demo logins are users 1-3
            seed_demo(conn, predictor)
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
            accounts = create_demo_accounts(conn)
            counts = seed_demo(conn, WaitTimePredictor.from_files(
                settings.model_path, settings.model_meta_path
            ))
            print(f"Demo data loaded: {counts['patients']} patient visits over a week, "
                  f"{counts['appointments']} appointments, {counts['doctors']} doctors, "
                  f"{counts['staff'] + accounts} staff accounts ({accounts} demo logins).")
        finally:
            conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
