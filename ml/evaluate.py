"""Figures for the report from the saved waiting-time model.

Loads ml/models/waiting_time_model.pkl, rebuilds the exact train/test split used
in training (the saved CSV + settings from model_meta.json) and writes PNGs to ml/reports/:

    actual_vs_predicted.png   parity plot on the held-out test set
    feature_importance.png    random-forest feature importance
    wait_vs_queue.png         predicted wait vs queue size for 1, 2, 3 doctors, each over
                              its valid load range (queue <= 12 x doctors), service 15 min,
                              11:00 - no flattening above 10
    residuals.png             residual (actual - predicted) vs predicted

After ``train_model.py --db`` the test set is the held-out real visits (data/hospital_visits.csv).

Usage:  python ml/evaluate.py
"""

from __future__ import annotations

import json

import matplotlib

matplotlib.use("Agg")

import joblib  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

from dataset import CSV_PATH, FEATURES, expected_wait, generate_dataset, max_queue  # noqa: E402
from train_model import META_PATH, ML_DIR, MODEL_PATH, REAL_CSV_PATH, split, split_with_real  # noqa: E402

REPORTS_DIR = ML_DIR / "reports"
DPI = 160

# One blue palette (light -> dark), validated for CVD separation on white.
BLUE_LIGHT, BLUE, BLUE_DARK = "#74b3f0", "#2f7fd6", "#1c4f96"
INK, MUTED, GRID = "#1f2933", "#616e7c", "#e4e7eb"

plt.rcParams.update({
    "figure.facecolor": "white",
    "axes.facecolor": "white",
    "axes.edgecolor": GRID,
    "axes.labelcolor": INK,
    "axes.titlesize": 13,
    "axes.titleweight": "bold",
    "axes.titlecolor": INK,
    "axes.labelsize": 11,
    "axes.grid": True,
    "axes.axisbelow": True,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "grid.color": GRID,
    "grid.linewidth": 0.8,
    "xtick.color": MUTED,
    "ytick.color": MUTED,
    "legend.frameon": False,
    "font.size": 10,
    "savefig.dpi": DPI,
    "savefig.bbox": "tight",
    "savefig.facecolor": "white",
})


def _save(fig, name: str) -> None:
    path = REPORTS_DIR / name
    fig.savefig(path)
    plt.close(fig)
    print(f"  wrote {path.relative_to(ML_DIR.parent)}")


def plot_actual_vs_predicted(y_true, y_pred, metrics) -> None:
    fig, ax = plt.subplots(figsize=(6, 6))
    hi = max(y_true.max(), y_pred.max()) * 1.05
    ax.plot([0, hi], [0, hi], color=MUTED, lw=1.2, ls="--", label="perfect prediction (y = x)")
    ax.scatter(y_true, y_pred, s=30, color=BLUE, alpha=0.75, edgecolor="white", linewidth=0.6,
               label=f"test samples (n = {len(y_true)})")
    ax.set(xlim=(0, hi), ylim=(0, hi), xlabel="Actual waiting time (min)", ylabel="Predicted waiting time (min)",
           title="Actual vs predicted waiting time (test set)")
    ax.set_aspect("equal")
    ax.text(0.04, 0.96, f"MAE {metrics['mae']:.1f} min\nRMSE {metrics['rmse']:.1f} min\nR² {metrics['r2']:.3f}",
            transform=ax.transAxes, va="top", color=INK,
            bbox=dict(boxstyle="round,pad=0.4", fc="white", ec=GRID))
    ax.legend(loc="lower right")
    _save(fig, "actual_vs_predicted.png")


def plot_feature_importance(importance: list[dict]) -> None:
    items = sorted(importance, key=lambda d: d["importance"])
    names = [d["feature"] for d in items]
    values = [d["importance"] for d in items]
    fig, ax = plt.subplots(figsize=(7, 3.6))
    bars = ax.barh(names, values, color=BLUE, height=0.6)
    for bar, v in zip(bars, values):
        ax.text(bar.get_width() + 0.01, bar.get_y() + bar.get_height() / 2, f"{v:.3f}",
                va="center", color=INK)
    ax.set(xlim=(0, max(values) * 1.18), xlabel="Importance (mean decrease in impurity)",
           title="Feature importance")
    ax.grid(axis="y", visible=False)
    _save(fig, "feature_importance.png")


def plot_wait_vs_queue(model) -> None:
    service, hour = 15.0, 11
    fig, ax = plt.subplots(figsize=(8, 5))
    for doctors, color in zip((1, 2, 3), (BLUE_DARK, BLUE, BLUE_LIGHT)):
        queue = np.arange(0, int(max_queue(doctors)) + 1)  # only the plausible load range
        X = pd.DataFrame({"queue_size": queue, "avg_service_time": service,
                          "hour_of_day": hour, "doctors_available": doctors})[list(FEATURES)]
        pred = model.predict(X)
        ax.plot(queue, expected_wait(queue, service, hour, doctors), color=color, lw=1, ls=":", alpha=0.9)
        ax.plot(queue, pred, color=color, lw=2, marker="o", ms=3.5,
                label=f"{doctors} doctor{'s' if doctors > 1 else ''}")
        ax.annotate(f"{doctors} dr (max {queue[-1]})", (queue[-1], pred[-1]), xytext=(6, 0),
                    textcoords="offset points", va="center", color=INK)
    ax.axvline(10, color=MUTED, lw=1, ls="--")
    ax.text(10.4, ax.get_ylim()[1] * 0.95, "old model's data ended at queue 10", color=MUTED, va="top")
    ax.plot([], [], color=MUTED, lw=1, ls=":", label="generator formula (no noise)")
    ax.set(xlim=(0, 45), ylim=(0, None), xlabel="Queue size (patients ahead)",
           ylabel="Predicted waiting time (min)",
           title="Predicted wait vs queue size (service 15 min, 11:00)")
    ax.text(0.99, 0.02, "each curve ends at its load limit: queue ≤ 12 × doctors", transform=ax.transAxes,
            ha="right", va="bottom", color=MUTED)
    ax.legend(loc="upper left", bbox_to_anchor=(0, 0.9))
    _save(fig, "wait_vs_queue.png")


def plot_residuals(y_true, y_pred) -> None:
    resid = y_true - y_pred
    fig, ax = plt.subplots(figsize=(7, 4.5))
    ax.axhline(0, color=MUTED, lw=1.2, ls="--")
    ax.scatter(y_pred, resid, s=30, color=BLUE, alpha=0.75, edgecolor="white", linewidth=0.6)
    ax.set(xlabel="Predicted waiting time (min)", ylabel="Residual: actual − predicted (min)",
           title="Residuals on the test set")
    ax.text(0.03, 0.05, f"mean {resid.mean():+.1f} min · std {resid.std():.1f} min", transform=ax.transAxes,
            ha="left", va="bottom", color=INK, bbox=dict(boxstyle="round,pad=0.4", fc="white", ec=GRID))
    _save(fig, "residuals.png")


def main() -> None:
    if not MODEL_PATH.exists() or not META_PATH.exists():
        raise SystemExit("Model not found - run `python train_model.py` first.")
    model = joblib.load(MODEL_PATH)
    meta = json.loads(META_PATH.read_text(encoding="utf-8"))
    params = meta.get("params", {})
    seed = params.get("seed", 42)

    # train_model.py always writes the CSV it trained on; fall back to regenerating it.
    real_samples = meta.get("real_samples", 0)
    n_synthetic = meta["n_samples"] - real_samples
    df = pd.read_csv(CSV_PATH) if CSV_PATH.exists() else None
    if df is None or len(df) != n_synthetic:
        df = generate_dataset(n_samples=n_synthetic, seed=seed)
    test_fraction = params.get("test_fraction", 0.25)
    if real_samples:  # trained with --db: the test set is the held-out real visits
        if not REAL_CSV_PATH.exists():
            raise SystemExit(f"{REAL_CSV_PATH} missing - re-run train_model.py --db first.")
        _, X_test, _, y_test = split_with_real(df, pd.read_csv(REAL_CSV_PATH), test_fraction, seed)
    else:
        _, X_test, _, y_test = split(df, test_fraction, seed)
    y_true = y_test.to_numpy()
    y_pred = model.predict(X_test)

    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Writing figures to {REPORTS_DIR}")
    plot_actual_vs_predicted(y_true, y_pred, meta["metrics"])
    plot_feature_importance(meta["feature_importance"])
    plot_wait_vs_queue(model)
    plot_residuals(y_true, y_pred)


if __name__ == "__main__":
    main()
