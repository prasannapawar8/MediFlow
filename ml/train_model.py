"""Train the MediFlow waiting-time model and save it with its metadata.

Usage (from any directory):

    python ml/train_model.py                     # generate 600 synthetic rows, train, save
    python ml/train_model.py --from-csv          # train on ml/data/waiting_time_synthetic.csv
    python ml/train_model.py --samples 1000 --trees 200

Outputs:
    ml/models/waiting_time_model.pkl   joblib RandomForestRegressor, fit on a DataFrame
                                       with the MODEL_FEATURES column names
    ml/models/model_meta.json          metrics, feature importance, training ranges
                                       (served by GET /api/model/info)
"""

from __future__ import annotations

import argparse
import json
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
    CSV_PATH, DATA_DIR, DATASET_NAME, FEATURES, LOAD_RULE, PATIENTS_PER_DOCTOR_MAX, TARGET, generate_dataset,
)

ML_DIR = Path(__file__).resolve().parent
MODELS_DIR = ML_DIR / "models"
MODEL_PATH = MODELS_DIR / "waiting_time_model.pkl"
META_PATH = MODELS_DIR / "model_meta.json"

MIN_SAMPLES_LEAF = 2
NOTE = "Synthetic data; metrics show the pipeline works, not real-hospital accuracy."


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


def split(df: pd.DataFrame, test_size: float, seed: int):
    """Deterministic train/test split shared by train_model.py and evaluate.py."""
    X = df[list(FEATURES)]
    y = df[TARGET]
    return train_test_split(X, y, test_size=test_size, random_state=seed)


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
          from_csv: bool = False) -> dict:
    df = load_data(samples, seed, from_csv)
    X_train, X_test, y_train, y_test = split(df, test_size, seed)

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
        "n_samples": int(len(df)),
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
    args = parser.parse_args()

    meta = train(args.samples, args.seed, args.test_size, args.trees, args.from_csv)
    print_summary(meta)


if __name__ == "__main__":
    main()
