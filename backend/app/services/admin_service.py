"""Administration: consistent database backups."""

from __future__ import annotations

import os
import sqlite3
import tempfile
from pathlib import Path

from app.db.connection import transaction
from app.services import activity_service
from app.services.activity_service import ActivityType
from app.services.common import now


def backup_filename() -> str:
    return f"mediflow-backup-{now():%Y%m%d-%H%M}.db"


def create_backup(conn: sqlite3.Connection) -> Path:
    """Snapshot the live database with the SQLite backup API into a temp file.

    The caller streams the file and deletes it afterwards. The download is logged first, so the
    snapshot itself records who took it.
    """
    with transaction(conn):
        activity_service.log(conn, ActivityType.BACKUP_DOWNLOADED, "Database backup downloaded")
    fd, name = tempfile.mkstemp(prefix="mediflow-backup-", suffix=".db")
    os.close(fd)
    path = Path(name)
    try:
        target = sqlite3.connect(path)
        try:
            conn.backup(target)
            target.execute("PRAGMA journal_mode = DELETE")  # a self-contained single file
        finally:
            target.close()
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path
