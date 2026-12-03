"""Staff accounts: creation, lookup, admin edits (approve, disable, role change, password reset)."""

from __future__ import annotations

import sqlite3
from typing import Any

from app.core.constants import Role, UserStatus
from app.core.errors import BusinessRuleError, ConflictError, NotFoundError
from app.core.security import hash_password
from app.db.connection import transaction
from app.schemas.user import UserCreate, UserUpdate
from app.services import activity_service
from app.services.activity_service import ActivityType
from app.services.common import now_iso, resolve_department

USER_COLUMNS = (
    "id, username, full_name, role, department, status, must_change_password, created_at, "
    "last_login_at"
)


def user_from_row(row: sqlite3.Row) -> dict[str, Any]:
    user = {key: row[key] for key in USER_COLUMNS.split(", ")}
    user["must_change_password"] = bool(user["must_change_password"])
    return user


def count_users(conn: sqlite3.Connection) -> int:
    return conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]


def get_user(conn: sqlite3.Connection, user_id: int) -> dict[str, Any]:
    row = conn.execute(f"SELECT {USER_COLUMNS} FROM users WHERE id = ?", (user_id,)).fetchone()
    if row is None:
        raise NotFoundError(f"User {user_id} not found")
    return user_from_row(row)


def list_users(conn: sqlite3.Connection, status: str | None = None) -> list[dict[str, Any]]:
    """Pending sign-ups first, then by full name."""
    sql = f"SELECT {USER_COLUMNS} FROM users"
    params: tuple[Any, ...] = ()
    if status:
        sql += " WHERE status = ?"
        params = (status,)
    sql += " ORDER BY status != ?, full_name COLLATE NOCASE, id"
    return [user_from_row(row) for row in conn.execute(sql, (*params, UserStatus.PENDING))]


def department_for(role: str, department: str | None) -> str | None:
    """Doctors need a configured department (400 otherwise); other roles have none."""
    if role != Role.DOCTOR:
        return None
    if not department:
        raise BusinessRuleError("Department is required for doctors")
    return resolve_department(department).name


def insert_user(
    conn: sqlite3.Connection,
    *,
    username: str,
    full_name: str,
    password_hash: str,
    role: str,
    department: str | None,
    status: str,
    must_change_password: bool,
) -> int:
    """INSERT inside the caller's transaction; a taken username is a 409.

    Hash the password (:func:`hash_password`, ~50 ms) *before* opening the transaction.
    """
    try:
        cursor = conn.execute(
            "INSERT INTO users (username, full_name, password_hash, role, department, status, "
            "must_change_password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (username, full_name, password_hash, role,
             department_for(role, department), status, int(must_change_password), now_iso()),
        )
    except sqlite3.IntegrityError:
        raise ConflictError(f"Username '{username}' is already taken") from None
    return cursor.lastrowid


def create_user(conn: sqlite3.Connection, data: UserCreate) -> dict[str, Any]:
    """Admin-created account: active, with a temporary password to change at first sign-in."""
    password_hash = hash_password(data.password)
    with transaction(conn):
        user_id = insert_user(
            conn, username=data.username, full_name=data.full_name, password_hash=password_hash,
            role=data.role, department=data.department, status=UserStatus.ACTIVE,
            must_change_password=True,
        )
        activity_service.log(
            conn, ActivityType.USER_CREATED, f"{data.full_name} ({data.role}) account created"
        )
    return get_user(conn, user_id)


def revoke_sessions(
    conn: sqlite3.Connection, user_id: int, keep_token_hash: str | None = None
) -> None:
    """Delete the user's sessions (all, or all but ``keep_token_hash``)."""
    conn.execute(
        "DELETE FROM sessions WHERE user_id = ? AND token_hash != ?",
        (user_id, keep_token_hash or ""),
    )


def _active_admins(conn: sqlite3.Connection) -> int:
    return conn.execute(
        "SELECT COUNT(*) FROM users WHERE role = ? AND status = ?",
        (Role.ADMIN, UserStatus.ACTIVE),
    ).fetchone()[0]


def update_user(
    conn: sqlite3.Connection, acting_user_id: int, user_id: int, data: UserUpdate
) -> dict[str, Any]:
    """Apply an admin's edit. Guards: no self-demotion/disable, keep at least one active admin."""
    fields = {name: getattr(data, name) for name in data.model_fields_set}
    password_hash = hash_password(fields["password"]) if fields.get("password") else None
    with transaction(conn):
        current = get_user(conn, user_id)
        role = fields.get("role") or current["role"]
        status = fields.get("status") or current["status"]
        was_active_admin = current["role"] == Role.ADMIN and current["status"] == UserStatus.ACTIVE
        loses_admin = was_active_admin and (role != Role.ADMIN or status != UserStatus.ACTIVE)
        if loses_admin and user_id == acting_user_id:
            raise BusinessRuleError("You cannot remove your own admin access")
        if loses_admin and _active_admins(conn) <= 1:
            raise BusinessRuleError("At least one active admin is required")

        department = fields["department"] if "department" in fields else current["department"]
        changes: dict[str, Any] = {
            "full_name": fields.get("full_name") or current["full_name"],
            "role": role,
            "department": department_for(role, department),
            "status": status,
        }
        summary = _change_summary(current, changes)
        if password_hash:
            changes["password_hash"] = password_hash
            changes["must_change_password"] = 1
            summary.append("password reset")
        if not summary:
            return current

        assignments = ", ".join(f"{column} = ?" for column in changes)
        conn.execute(f"UPDATE users SET {assignments} WHERE id = ?", (*changes.values(), user_id))
        if status != UserStatus.ACTIVE or "password_hash" in changes:
            revoke_sessions(conn, user_id)
        activity_service.log(
            conn, ActivityType.USER_UPDATED, f"{changes['full_name']}: {', '.join(summary)}"
        )
    return get_user(conn, user_id)


def _change_summary(current: dict[str, Any], changes: dict[str, Any]) -> list[str]:
    """Human-readable list of what an edit changes, for the activity feed."""
    summary: list[str] = []
    if changes["status"] != current["status"]:
        summary.append({
            (UserStatus.PENDING, UserStatus.ACTIVE): "approved",
            (UserStatus.DISABLED, UserStatus.ACTIVE): "re-enabled",
        }.get((current["status"], changes["status"]), changes["status"]))
    if changes["role"] != current["role"]:
        summary.append(f"role {current['role']} → {changes['role']}")
    if changes["department"] != current["department"] and changes["role"] == Role.DOCTOR:
        summary.append(f"department {changes['department']}")
    if changes["full_name"] != current["full_name"]:
        summary.append(f"renamed from {current['full_name']}")
    return summary
