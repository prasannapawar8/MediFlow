"""Sign-in, sessions, first-run setup, self-signup and password changes."""

from __future__ import annotations

import logging
import sqlite3
from datetime import timedelta
from typing import Any

from app.core.config import Settings
from app.core.constants import Role, UserStatus
from app.core.errors import (
    BusinessRuleError,
    NotAuthenticatedError,
    PermissionDeniedError,
    TooManyAttemptsError,
)
from app.core.security import (
    LoginThrottle,
    burn_password_check,
    hash_password,
    hash_session_token,
    new_session_token,
    verify_password,
)
from app.db.connection import transaction
from app.schemas.user import ChangePasswordRequest, SetupRequest, SignupRequest
from app.services import activity_service, settings_service, user_service
from app.services.activity_service import ActivityType
from app.services.common import now, now_iso

logger = logging.getLogger("mediflow.auth")


def create_session(conn: sqlite3.Connection, user_id: int, hours: int) -> str:
    """Store a new session (inside the caller's transaction) and return its cookie token."""
    token = new_session_token()
    created = now()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
        (hash_session_token(token), user_id, created.isoformat(timespec="seconds"),
         (created + timedelta(hours=hours)).isoformat(timespec="seconds")),
    )
    return token


def user_for_token(conn: sqlite3.Connection, token: str | None) -> dict[str, Any] | None:
    """The active user owning an unexpired session, else ``None``."""
    if not token:
        return None
    row = conn.execute(
        f"SELECT {', '.join('u.' + c for c in user_service.USER_COLUMNS.split(', '))} "
        "FROM sessions s JOIN users u ON u.id = s.user_id "
        "WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = ?",
        (hash_session_token(token), now_iso(), UserStatus.ACTIVE),
    ).fetchone()
    return None if row is None else user_service.user_from_row(row)


def setup(
    conn: sqlite3.Connection, settings: Settings, data: SetupRequest
) -> tuple[dict[str, Any], str]:
    """First run: create the first admin, store the hospital name, sign them in."""
    password_hash = hash_password(data.password)
    with transaction(conn):
        if user_service.count_users(conn):
            raise PermissionDeniedError("Setup is already complete")
        user_id = user_service.insert_user(
            conn, username=data.username, full_name=data.full_name, password_hash=password_hash,
            role=Role.ADMIN, department=None, status=UserStatus.ACTIVE, must_change_password=False,
        )
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_iso(), user_id))
        settings_service.put(conn, settings_service.HOSPITAL_NAME, data.hospital_name)
        activity_service.log(
            conn, ActivityType.USER_CREATED,
            f"Setup complete — {data.full_name} is the first admin of {data.hospital_name}",
        )
        token = create_session(conn, user_id, settings.session_hours)
    logger.info("Setup complete: first admin %r created", data.username)
    return user_service.get_user(conn, user_id), token


def login(
    conn: sqlite3.Connection,
    settings: Settings,
    throttle: LoginThrottle,
    username: str,
    password: str,
    client_ip: str,
) -> tuple[dict[str, Any], str]:
    """Check credentials (with lockout) and open a session. Returns ``(user, token)``."""
    key = (username, client_ip)
    retry_after = throttle.retry_after(key)
    if retry_after:
        minutes = -(-retry_after // 60)
        raise TooManyAttemptsError(
            f"Too many failed sign-in attempts — try again in {minutes} min", retry_after
        )

    row = conn.execute(
        "SELECT id, password_hash, status FROM users WHERE username = ?", (username,)
    ).fetchone()
    if row is None:
        burn_password_check(password)
    if row is None or not verify_password(password, row["password_hash"]):
        throttle.record_failure(key)
        if throttle.retry_after(key):
            logger.warning("Sign-in locked for %r from %s after repeated failures",
                           username, client_ip)
        raise NotAuthenticatedError("Invalid username or password")
    if row["status"] == UserStatus.PENDING:
        raise PermissionDeniedError("Your account is waiting for admin approval")
    if row["status"] != UserStatus.ACTIVE:
        raise PermissionDeniedError("Your account has been disabled")

    throttle.reset(key)
    with transaction(conn):
        conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_iso(),))
        conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (now_iso(), row["id"]))
        token = create_session(conn, row["id"], settings.session_hours)
    logger.info("User %r signed in from %s", username, client_ip)
    return user_service.get_user(conn, row["id"]), token


def logout(conn: sqlite3.Connection, token: str | None) -> None:
    if token:
        conn.execute("DELETE FROM sessions WHERE token_hash = ?", (hash_session_token(token),))


def signup(conn: sqlite3.Connection, settings: Settings, data: SignupRequest) -> dict[str, Any]:
    """Staff self-signup: a pending account an admin must approve."""
    if not settings_service.allow_signup(conn, settings):
        raise PermissionDeniedError(
            "Sign-up is turned off — ask your administrator for an account"
        )
    user_service.department_for(data.role, data.department)  # 400 before the slow hash
    password_hash = hash_password(data.password)
    with transaction(conn):
        user_id = user_service.insert_user(
            conn, username=data.username, full_name=data.full_name, password_hash=password_hash,
            role=data.role, department=data.department, status=UserStatus.PENDING,
            must_change_password=False,
        )
        activity_service.log(
            conn, ActivityType.USER_SIGNUP,
            f"{data.full_name} requested a {data.role} account — awaiting approval",
        )
    return user_service.get_user(conn, user_id)


def change_password(
    conn: sqlite3.Connection, user_id: int, token: str | None, data: ChangePasswordRequest
) -> None:
    """Replace the password, clear ``must_change_password``, sign out the user's other sessions."""
    row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None or not verify_password(data.current_password, row["password_hash"]):
        raise BusinessRuleError("Current password is incorrect")
    password_hash = hash_password(data.new_password)
    with transaction(conn):
        conn.execute(
            "UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?",
            (password_hash, user_id),
        )
        user_service.revoke_sessions(conn, user_id, keep_token_hash=hash_session_token(token or ""))


def ensure_env_admin(conn: sqlite3.Connection, settings: Settings) -> None:
    """Create ``MEDIFLOW_ADMIN_USERNAME`` / ``_PASSWORD`` as the first admin on an empty DB."""
    if not settings.admin_password or user_service.count_users(conn):
        return
    password_hash = hash_password(settings.admin_password)
    with transaction(conn):
        user_service.insert_user(
            conn, username=settings.admin_username.strip().lower(), full_name="Administrator",
            password_hash=password_hash, role=Role.ADMIN, department=None,
            status=UserStatus.ACTIVE, must_change_password=False,
        )
    logger.info("Created admin %r from MEDIFLOW_ADMIN_PASSWORD", settings.admin_username)
