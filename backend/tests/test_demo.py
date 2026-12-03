"""The demo dataset (``app/db/demo.py``): a believable week plus a live queue, at any hour."""
from __future__ import annotations

from datetime import datetime

import pytest

from app.core.config import Settings
from app.db.connection import connect
from app.db.demo import seed_demo
from app.db.schema import init_database
from app.services.prediction_service import WaitTimePredictor


@pytest.mark.parametrize("now", ["2026-12-04T11:30:00", "2026-12-04T08:50:00",
                                 "2026-12-04T21:30:00"])
def test_demo_week_and_live_queue(settings: Settings, now: str) -> None:
    init_database(settings.db_path)
    conn = connect(settings.db_path)
    try:
        counts = seed_demo(conn, WaitTimePredictor.from_files(
            settings.model_path, settings.model_meta_path), now=datetime.fromisoformat(now))
        q = lambda sql, *a: conn.execute(sql, a).fetchall()  # noqa: E731
        today = now[:10]

        assert counts["patients"] > 600 and counts["appointments"] > 40
        assert len(q("SELECT DISTINCT substr(registered_at, 1, 10) FROM patients")) == 7
        assert not q("SELECT 1 FROM patients WHERE registered_at > ?", now)

        live = dict(q("SELECT status, COUNT(*) FROM patients "
                      "WHERE substr(registered_at, 1, 10) = ? GROUP BY status", today))
        assert live.get("Waiting", 0) >= 5
        assert live.get("Completed", 0) >= 10
        assert live.get("In Consultation", 0) >= 1

        # Never more patients with a doctor than the department has doctors on duty.
        on_duty = dict(q("SELECT department, COUNT(*) FROM doctors WHERE available = 1 "
                         "GROUP BY department"))
        for dept, busy in q("SELECT department, COUNT(*) FROM patients "
                            "WHERE status IN ('Called', 'In Consultation') GROUP BY department"):
            assert busy <= on_duty[dept], dept

        # Earlier days are closed out; every action is attributed to a member of staff.
        assert not q("SELECT 1 FROM patients WHERE substr(registered_at, 1, 10) < ? "
                     "AND status != 'Completed'", today)
        assert not q("SELECT 1 FROM activity_log WHERE actor IS NULL OR actor = ''")
    finally:
        conn.close()
