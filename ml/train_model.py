"""Train the MediFlow waiting-time model and save it with its metadata.

Usage (from any directory):

    python ml/train_model.py                     # generate 600 synthetic rows, train, save
    python ml/train_model.py --from-csv          # train on ml/data/waiting_time_synthetic.csv
    python ml/train_model.py --samples 1000 --trees 200
    python ml/train_model.py --db backend/data/hospital.db   # add real visits (see below)

Real hospital data (``--db``): every patient registered by MediFlow stores the estimate printed on
the ticket and the model inputs used for it. Patients who have been called give one real row each:
features = those stored inputs, target = actual wait (called_at - registered_at). With at least
``--min-real`` rows (default 50) the model trains on synthetic + real rows; a quarter of the real
rows is held out as the test set, so the reported metrics are on real visits only.

Outputs:
    ml/models/waiting_time_model.pkl   joblib RandomForestRegressor, fit on a DataFrame
                                       with the MODEL_FEATURES column names
    ml/models/model_meta.json          metrics, feature importance, training ranges
                                       (served by GET /api/model/info)
"""

from __future__ import annotations

import argparse
import json
import sqlite3
from datetime import datetime
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import RandomForestRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.model_selection import KFold, cross_val_score, train_test_split

from dataset import (
    CSV_PATH, DATA_DIR, DATASET_NAME, FEATURES, LOAD_RULE, MAX_WAIT_MIN, PATIENTS_PER_DOCTOR_MAX, TARGET,
    generate_dataset,
)

ML_DIR = Path(__file__).resolve().parent
MODELS_DIR = ML_DIR / "models"
MODEL_PATH = MODELS_DIR / "waiting_time_model.pkl"
META_PATH = MODELS_DIR / "model_meta.json"

REAL_CSV_PATH = DATA_DIR / "hospital_visits.csv"  # real rows of the last --db run (no personal data)

MIN_SAMPLES_LEAF = 2
MIN_REAL_DEFAULT = 50
NOTE = "Synthetic data; metrics show the pipeline works, not real-hospital accuracy."

# Called patients with a stored registration snapshot -> one training row each.
REAL_ROWS_SQL = """
    SELECT est_queue_size AS queue_size, est_avg_service_time AS avg_service_time,
           est_hour AS hour_of_day, est_doctors_available AS doctors_available,
           (julianday(called_at) - julianday(registered_at)) * 1440.0 AS waiting_time
    FROM patients
    WHERE called_at IS NOT NULL AND registered_at IS NOT NULL
      AND est_queue_size IS NOT NULL AND est_avg_service_time IS NOT NULL
      AND est_hour IS NOT NULL AND est_doctors_available IS NOT NULL
    ORDER BY id
"""


def load_data(samples: int, seed: int, from_csv: bool) -> pd.DataFrame:
    """Load the CSV if asked (and present); otherwise generate and save a fresh copy."""
    if from_csv:
        if not CSV_PATH.exists():
            raise SystemExit(f"CSV not found: {CSV_PATH} (run `python dataset.py` first)")
        return pd.read_csv(CSV_PATH)
    df = generate_dataset(n_samples=samples, seed=seed)
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    df.to_csv(CSV_PATH, index=False)
    return df


def load_real_rows(db_path: Path) -> pd.DataFrame:
    """Real visits from a MediFlow database (opened read-only): snapshot inputs + actual wait."""
    if not db_path.is_file():
        raise SystemExit(f"Database not found: {db_path}")
    conn = sqlite3.connect(f"file:{db_path.resolve().as_posix()}?mode=ro", uri=True)
    try:
        df = pd.read_sql_query(REAL_ROWS_SQL, conn)
    finally:
        conn.close()
    df = df[(df[TARGET] >= 0) & (df[TARGET] <= MAX_WAIT_MIN)]  # drop clock glitches
    df = df.astype({"queue_size": int, "avg_service_time": float, "hour_of_day": int,
                    "doctors_available": int})
    df[TARGET] = df[TARGET].round(1)
    return df[[*FEATURES, TARGET]].reset_index(drop=True)


def split(df: pd.DataFrame, test_size: float, seed: int):
    """Deterministic train/test split shared by train_model.py and evaluate.py."""
    X = df[list(FEATURES)]
    y = df[TARGET]
    return train_test_split(X, y, test_size=test_size, random_state=seed)


def split_with_real(synthetic: pd.DataFrame, real: pd.DataFrame, test_size: float, seed: int):
    """Train on all synthetic rows plus part of the real rows; test only on held-out real rows."""
    X_real_train, X_test, y_real_train, y_test = split(real, test_size, seed)
    X_train = pd.concat([synthetic[list(FEATURES)], X_real_train], ignore_index=True)
    y_train = pd.concat([synthetic[TARGET], y_real_train], ignore_index=True)
    return X_train, X_test, y_train, y_test


def build_model(trees: int, seed: int) -> RandomForestRegressor:
    return RandomForestRegressor(
        n_estimators=trees,
        min_samples_leaf=MIN_SAMPLES_LEAF,
        random_state=seed,
        n_jobs=-1,
    )


def _range(series: pd.Series) -> dict:
    lo, hi = series.min(), series.max()
    if pd.api.types.is_integer_dtype(series):
        return {"min": int(lo), "max": int(hi)}
    return {"min": round(float(lo), 2), "max": round(float(hi), 2)}


def train(samples: int = 600, seed: int = 42, test_size: float = 0.25, trees: int = 100,
          from_csv: bool = False, db: Path | None = None, min_real: int = MIN_REAL_DEFAULT) -> dict:
    real = None
    if db is not None:
        real = load_real_rows(db)
        if len(real) < min_real:
            raise SystemExit(f"Only {len(real)} called patients with a stored estimate in {db} "
                             f"(need {min_real}); model not retrained.")
    df = load_data(samples, seed, from_csv)
    if real is None:
        X_train, X_test, y_train, y_test = split(df, test_size, seed)
    else:
        X_train, X_test, y_train, y_test = split_with_real(df, real, test_size, seed)
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        real.to_csv(REAL_CSV_PATH, index=False)  # lets evaluate.py rebuild the same split

    # Robustness check: 5-fold CV on the training part only (test set stays untouched).
    cv = KFold(n_splits=5, shuffle=True, random_state=seed)
    cv_mae = -cross_val_score(build_model(trees, seed), X_train, y_train,
                              cv=cv, scoring="neg_mean_absolute_error")

    model = build_model(trees, seed)
    model.fit(X_train, y_train)
    # Serving predicts one row at a time; a thread pool per call only adds latency.
    model.set_params(n_jobs=1)

    pred = model.predict(X_test)
    metrics = {
        "mae": round(float(mean_absolute_error(y_test, pred)), 2),
        "rmse": round(float(np.sqrt(mean_squared_error(y_test, pred))), 2),
        "r2": round(float(r2_score(y_test, pred)), 3),
        "cv_mae_mean": round(float(cv_mae.mean()), 2),
        "cv_mae_std": round(float(cv_mae.std()), 2),
    }
    importance = sorted(
        ({"feature": f, "importance": round(float(i), 4)} for f, i in zip(FEATURES, model.feature_importances_)),
        key=lambda d: d["importance"],
        reverse=True,
    )

    meta = {
        "model": "RandomForestRegressor",
        "n_estimators": trees,
        "trained_at": datetime.now().isoformat(timespec="seconds"),
        "dataset": DATASET_NAME,
        "n_samples": int(len(X_train) + len(X_test)),
        "train_size": int(len(X_train)),
        "test_size": int(len(X_test)),
        "metrics": metrics,
        "feature_importance": importance,
        "feature_ranges": {f: _range(X_train[f]) for f in FEATURES},
        "load_rule": LOAD_RULE,
        "max_queue_per_doctor": PATIENTS_PER_DOCTOR_MAX,
        "target_range": _range(y_train),
        "features": list(FEATURES),
        "target": f"{TARGET} (minutes)",
        "params": {"seed": seed, "test_fraction": test_size, "min_samples_leaf": MIN_SAMPLES_LEAF},
        "sklearn_version": sklearn.__version__,
        "note": NOTE,
    }
    if real is not None:
        meta["dataset"] = f"{DATASET_NAME} + {len(real)} hospital visits"
        meta["real_samples"] = int(len(real))
        meta["note"] = (f"Trained on synthetic data plus {len(real)} real visits; test metrics are on "
                        f"{len(X_test)} held-out real visits.")

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, MODEL_PATH, compress=3)
    META_PATH.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


def print_summary(meta: dict) -> None:
    m = meta["metrics"]
    line = "-" * 46
    print(line)
    print(f" Waiting-time model  ({meta['model']}, {meta['n_estimators']} trees)")
    print(f" Dataset  {meta['dataset']}: {meta['n_samples']} rows "
          f"(train {meta['train_size']} / test {meta['test_size']})")
    print(line)
    print(f" {'Metric':<26}{'Value':>18}")
    print(f" {'MAE (test, min)':<26}{m['mae']:>18.2f}")
    print(f" {'RMSE (test, min)':<26}{m['rmse']:>18.2f}")
    print(f" {'R^2 (test)':<26}{m['r2']:>18.3f}")
    print(f" {'5-fold CV MAE (train, min)':<26}{m['cv_mae_mean']:>11.2f} +- {m['cv_mae_std']:<4.2f}")
    print(line)
    print(" Feature importance")
    for item in meta["feature_importance"]:
        bar = "#" * round(item["importance"] * 30)
        print(f"   {item['feature']:<20}{item['importance']:>7.3f}  {bar}")
    print(line)
    print(f" Saved {MODEL_PATH.relative_to(ML_DIR.parent)} ({MODEL_PATH.stat().st_size / 1024:.0f} KB)")
    print(f" Saved {META_PATH.relative_to(ML_DIR.parent)}")
    print(f" Note: {meta['note']}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Train the MediFlow waiting-time model.")
    parser.add_argument("--samples", type=int, default=600, help="rows to generate (default 600)")
    parser.add_argument("--seed", type=int, default=42, help="seed for data, split and forest (default 42)")
    parser.add_argument("--test-size", type=float, default=0.25, help="held-out fraction (default 0.25)")
    parser.add_argument("--trees", type=int, default=100, help="number of trees (default 100)")
    parser.add_argument("--from-csv", action="store_true", help=f"load {CSV_PATH.name} instead of generating")
    parser.add_argument("--db", type=Path, help="MediFlow database: also train on its real visits")
    parser.add_argument("--min-real", type=int, default=MIN_REAL_DEFAULT,
                        help=f"real visits needed to use --db (default {MIN_REAL_DEFAULT})")
    args = parser.parse_args()

    meta = train(args.samples, args.seed, args.test_size, args.trees, args.from_csv, args.db, args.min_real)
    print_summary(meta)


if __name__ == "__main__":
    main()
