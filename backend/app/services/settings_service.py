"""Admin-editable settings (``app_settings`` table) layered over the environment defaults."""

from __future__ import annotations

import sqlite3
from typing import Any, Final

from app.core.config import Settings
from app.core.constants import APP_VERSION, DEMO_ACCOUNTS, PaymentMethod
from app.db.connection import transaction
from app.schemas.system import SettingsUpdate
from app.services import activity_service, user_service
from app.services.activity_service import ActivityType

HOSPITAL_NAME: Final = "hospital_name"
ALLOW_SIGNUP: Final = "allow_signup"


def _get(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    return None if row is None else row["value"]


def put(conn: sqlite3.Connection, key: str, value: str) -> None:
    """Upsert one setting inside the caller's transaction."""
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def hospital_name(conn: sqlite3.Connection, settings: Settings) -> str:
    return _get(conn, HOSPITAL_NAME) or settings.hospital_name


def allow_signup(conn: sqlite3.Connection, settings: Settings) -> bool:
    stored = _get(conn, ALLOW_SIGNUP)
    return settings.allow_signup if stored is None else stored == "1"


def public_config(conn: sqlite3.Connection, settings: Settings) -> dict[str, Any]:
    """Everything the frontend needs before (and after) sign-in — no secrets."""
    name = hospital_name(conn, settings)
    return {
        "hospital_name": name,
        "version": APP_VERSION,
        "environment": settings.env,
        "demo_mode": settings.demo_mode,
        "demo_accounts": [
            {"username": username, "password": password, "role": role}
            for username, password, _, role, _ in DEMO_ACCOUNTS
        ] if settings.demo_mode else [],
        "allow_signup": allow_signup(conn, settings),
        "needs_setup": user_service.count_users(conn) == 0,
        "payments": {
            "counter_methods": list(PaymentMethod.COUNTER),
            "upi_id": settings.upi_id or None,
            "upi_payee": settings.upi_payee or name,
            "online": settings.online_payments_enabled,
            "razorpay_key_id": settings.razorpay_key_id if settings.online_payments_enabled
            else None,
        },
    }


def update(conn: sqlite3.Connection, settings: Settings, data: SettingsUpdate) -> dict[str, Any]:
    """Store the fields sent and log what changed; returns the new public config."""
    changes: list[str] = []
    with transaction(conn):
        if data.hospital_name is not None and data.hospital_name != hospital_name(conn, settings):
            put(conn, HOSPITAL_NAME, data.hospital_name)
            changes.append(f"hospital name set to {data.hospital_name}")
        if data.allow_signup is not None and data.allow_signup != allow_signup(conn, settings):
            put(conn, ALLOW_SIGNUP, "1" if data.allow_signup else "0")
            changes.append(f"staff sign-up turned {'on' if data.allow_signup else 'off'}")
        if changes:
            message = "Settings changed: " + "; ".join(changes)
            activity_service.log(conn, ActivityType.SETTINGS_CHANGED, message)
    return public_config(conn, settings)
