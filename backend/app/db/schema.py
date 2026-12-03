"""Database schema with additive migrations.

Every column (except the primary key) is declared once in ``COLUMNS``. A fresh database gets the
full CREATE TABLE; an older database (e.g. a v2.1 ``hospital.db``) gets each missing column added
with ``ALTER TABLE … ADD COLUMN``, so declarations must stay ADD-COLUMN compatible
(no UNIQUE / PRIMARY KEY, and NOT NULL only together with a DEFAULT).
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from app.db.connection import connect
from app.db.seed import seed_default_doctors

COLUMNS: dict[str, tuple[tuple[str, str], ...]] = {
    "patients": (
        ("token", "TEXT"),
        ("name", "TEXT NOT NULL DEFAULT ''"),
        ("age", "INTEGER"),
        ("gender", "TEXT"),
        ("mobile", "TEXT"),
        ("place", "TEXT"),
        ("department", "TEXT NOT NULL DEFAULT ''"),
        ("priority", "TEXT NOT NULL DEFAULT 'Normal'"),
        ("status", "TEXT NOT NULL DEFAULT 'Waiting'"),
        ("registered_at", "TEXT"),
        ("called_at", "TEXT"),
        ("started_at", "TEXT"),
        ("completed_at", "TEXT"),
        ("payment_id", "TEXT"),  # receipt number RCPT-YYYYMMDD-NNNN
        ("amount_paid", "INTEGER"),
        ("payment_method", "TEXT"),
        ("payment_ref", "TEXT"),
        ("paid_at", "TEXT"),
        # Estimate printed on the ticket and the model inputs behind it (live accuracy, retraining).
        ("estimate_at_registration_min", "REAL"),
        ("estimate_source_at_registration", "TEXT"),
        ("est_queue_size", "INTEGER"),
        ("est_avg_service_time", "REAL"),
        ("est_hour", "INTEGER"),
        ("est_doctors_available", "INTEGER"),
    ),
    "doctors": (
        ("name", "TEXT NOT NULL DEFAULT ''"),
        ("department", "TEXT NOT NULL DEFAULT ''"),
        ("qualification", "TEXT NOT NULL DEFAULT ''"),
        ("available", "INTEGER NOT NULL DEFAULT 1"),
    ),
    "appointments": (
        ("patient_name", "TEXT NOT NULL DEFAULT ''"),
        ("mobile", "TEXT"),
        ("department", "TEXT NOT NULL DEFAULT ''"),
        ("doctor_id", "INTEGER REFERENCES doctors(id)"),
        ("date", "TEXT"),
        ("time", "TEXT"),
        ("reason", "TEXT"),
        ("status", "TEXT NOT NULL DEFAULT 'Scheduled'"),
        ("fee", "INTEGER"),
        ("payment_id", "TEXT"),
        ("amount_paid", "INTEGER"),
        ("payment_method", "TEXT"),
        ("payment_ref", "TEXT"),
        ("paid_at", "TEXT"),
        ("created_at", "TEXT"),
    ),
    # Razorpay orders created by this server; an order can pay for one thing, once.
    "payment_orders": (
        ("order_id", "TEXT NOT NULL DEFAULT ''"),
        ("purpose", "TEXT NOT NULL DEFAULT ''"),
        ("ref", "TEXT NOT NULL DEFAULT ''"),
        ("amount", "INTEGER NOT NULL DEFAULT 0"),
        ("created_at", "TEXT"),
        ("used_at", "TEXT"),
    ),
    "activity_log": (
        ("type", "TEXT NOT NULL DEFAULT ''"),
        ("message", "TEXT NOT NULL DEFAULT ''"),
        ("token", "TEXT"),
        ("created_at", "TEXT"),
        ("actor", "TEXT"),  # full name of the signed-in user; NULL for system / signup events
    ),
    "users": (
        ("username", "TEXT NOT NULL DEFAULT ''"),  # stored lower-case; unique index below
        ("full_name", "TEXT NOT NULL DEFAULT ''"),
        ("password_hash", "TEXT NOT NULL DEFAULT ''"),
        ("role", "TEXT NOT NULL DEFAULT 'reception'"),
        ("department", "TEXT"),
        ("status", "TEXT NOT NULL DEFAULT 'pending'"),
        ("must_change_password", "INTEGER NOT NULL DEFAULT 0"),
        ("created_at", "TEXT"),
        ("last_login_at", "TEXT"),
    ),
    # Server-side sessions: only the SHA-256 of the cookie token is stored.
    "sessions": (
        ("token_hash", "TEXT NOT NULL DEFAULT ''"),
        ("user_id", "INTEGER REFERENCES users(id)"),
        ("created_at", "TEXT"),
        ("expires_at", "TEXT"),
    ),
    # Admin-editable settings that override the environment defaults (hospital_name, allow_signup).
    "app_settings": (
        ("key", "TEXT NOT NULL DEFAULT ''"),
        ("value", "TEXT"),
    ),
}

INDEXES = (
    "CREATE INDEX IF NOT EXISTS idx_patients_department_status ON patients(department, status)",
    "CREATE INDEX IF NOT EXISTS idx_patients_token ON patients(token)",
    "CREATE INDEX IF NOT EXISTS idx_patients_registered_at ON patients(registered_at)",
    "CREATE INDEX IF NOT EXISTS idx_patients_called_at ON patients(called_at)",
    "CREATE INDEX IF NOT EXISTS idx_patients_paid_at ON patients(paid_at)",
    "CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(date)",
    "CREATE INDEX IF NOT EXISTS idx_appointments_paid_at ON appointments(paid_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_orders_order_id ON payment_orders(order_id)",
    "CREATE INDEX IF NOT EXISTS idx_doctors_department ON doctors(department)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username ON users(username)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash)",
    "CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_app_settings_key ON app_settings(key)",
)


def _create_table_sql(table: str) -> str:
    columns = ",\n  ".join(f"{name} {decl}" for name, decl in COLUMNS[table])
    return (
        f"CREATE TABLE IF NOT EXISTS {table} (\n"
        f"  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  {columns}\n)"
    )


def _existing_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row["name"] for row in conn.execute(f"PRAGMA table_info({table})")}


def create_schema(conn: sqlite3.Connection) -> None:
    """Create missing tables, add missing columns, then create indexes (idempotent)."""
    for table, columns in COLUMNS.items():
        conn.execute(_create_table_sql(table))
        existing = _existing_columns(conn, table)
        for name, decl in columns:
            if name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
    for statement in INDEXES:
        conn.execute(statement)


def init_database(db_path: Path) -> None:
    """Create/migrate the schema and seed the default doctors on first run."""
    conn = connect(db_path)
    try:
        create_schema(conn)
        seed_default_doctors(conn)
    finally:
        conn.close()
