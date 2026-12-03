"""ml/train_model.py --db: retraining on real visits recorded by MediFlow (small and fast)."""

from __future__ import annotations

import json
import sys
from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path
from types import ModuleType

import pytest

from app.core.config import REPO_ROOT
from app.db.connection import connect
from app.db.schema import init_database

ML_DIR = REPO_ROOT / "ml"


@pytest.fixture
def train_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    """The training module with every output redirected to ``tmp_path`` (ml/ stays untouched)."""
    monkeypatch.syspath_prepend(str(ML_DIR))
    import train_model as module

    for name, path in {
        "MODELS_DIR": tmp_path, "MODEL_PATH": tmp_path / "model.pkl",
        "META_PATH": tmp_path / "meta.json", "DATA_DIR": tmp_path,
        "CSV_PATH": tmp_path / "synthetic.csv", "REAL_CSV_PATH": tmp_path / "visits.csv",
    }.items():
        monkeypatch.setattr(module, name, path)
    yield module
    sys.modules.pop("train_model", None)
    sys.modules.pop("dataset", None)


def hospital_db(path: Path, called: int) -> Path:
    """A MediFlow database with ``called`` called patients that carry a registration snapshot."""
    init_database(path)
    conn = connect(path)
    start = datetime(2026, 11, 2, 9, 0, 0)
    rows = []
    for i in range(called):
        registered = start + timedelta(days=i // 10, minutes=7 * (i % 10))
        queue, doctors, service = 1 + i % 8, 1 + i % 2, 10.0 + 5 * (i % 3)
        wait = queue * service / doctors + 3
        rows.append((f"T{i + 1:03d}", "Cardiology", registered.isoformat(),
                     (registered + timedelta(minutes=wait)).isoformat(), wait, queue, service,
                     registered.hour, doctors))
    conn.executemany(
        "INSERT INTO patients (token, department, status, registered_at, called_at, "
        "estimate_at_registration_min, est_queue_size, est_avg_service_time, est_hour, "
        "est_doctors_available) VALUES (?, ?, 'Completed', ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    # Not usable: never called / registered before snapshots existed.
    conn.execute("INSERT INTO patients (token, department, status, registered_at, est_queue_size, "
                 "est_avg_service_time, est_hour, est_doctors_available) "
                 "VALUES ('T900', 'ENT', 'Waiting', '2026-12-01T10:00:00', 1, 10, 10, 1)")
    conn.execute("INSERT INTO patients (token, department, status, registered_at, called_at) "
                 "VALUES ('T901', 'ENT', 'Called', '2026-12-01T10:00:00', '2026-12-01T10:20:00')")
    conn.close()
    return path


def test_load_real_rows(train_model: ModuleType, tmp_path: Path) -> None:
    real = train_model.load_real_rows(hospital_db(tmp_path / "h.db", called=12))
    assert list(real.columns) == [*train_model.FEATURES, train_model.TARGET]
    assert len(real) == 12
    first = real.iloc[0]
    assert (first.queue_size, first.avg_service_time, first.doctors_available) == (1, 10.0, 1)
    assert first.waiting_time == pytest.approx(13.0, abs=0.1)


def test_train_with_real_visits(train_model: ModuleType, tmp_path: Path) -> None:
    db = hospital_db(tmp_path / "h.db", called=60)
    meta = train_model.train(samples=120, trees=10, db=db, min_real=50)

    assert meta["dataset"] == "synthetic-queueing-v2 + 60 hospital visits"
    assert meta["real_samples"] == 60
    assert meta["n_samples"] == 180
    assert meta["test_size"] == 15  # 25 % of the real rows, held out
    assert meta["train_size"] == 120 + 45
    assert "real visits" in meta["note"]
    assert json.loads((tmp_path / "meta.json").read_text(encoding="utf-8")) == meta
    assert (tmp_path / "model.pkl").is_file()
    assert len((tmp_path / "visits.csv").read_text(encoding="utf-8").splitlines()) == 61


def test_train_refuses_too_few_real_visits(train_model: ModuleType, tmp_path: Path) -> None:
    db = hospital_db(tmp_path / "h.db", called=10)
    with pytest.raises(SystemExit, match="Only 10"):
        train_model.train(samples=120, trees=10, db=db, min_real=50)
    assert not (tmp_path / "model.pkl").exists()
