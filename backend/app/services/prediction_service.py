"""Waiting-time model wrapper with a queueing heuristic fallback."""

from __future__ import annotations

import json
import logging
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import joblib
import pandas as pd

from app.core.constants import MODEL_FEATURES
from app.core.errors import ServiceUnavailableError

logger = logging.getLogger(__name__)

EstimateSource = Literal["model", "heuristic"]

PREDICTION_NOTE = (
    "Estimate from a model trained on synthetic data — not validated on real hospital data."
)

_INFO_KEYS = (
    "model", "n_estimators", "trained_at", "dataset", "n_samples", "train_size", "test_size",
    "metrics", "feature_importance", "feature_ranges", "max_queue_per_doctor", "load_rule",
    "real_samples", "note",
)


@dataclass(frozen=True, slots=True)
class WaitInput:
    queue_size: int
    avg_service_time: float
    hour_of_day: int
    doctors_available: int


def heuristic_wait(item: WaitInput) -> float:
    """p × avg_service_time / doctors — the fallback when no model file is available."""
    return _clean(item.queue_size * item.avg_service_time / max(1, item.doctors_available))


def _clean(value: float) -> float:
    return round(max(0.0, float(value)), 1)


class WaitTimePredictor:
    def __init__(self, model: Any | None = None, meta: dict[str, Any] | None = None) -> None:
        self._model = model
        self.meta: dict[str, Any] = meta or {}

    @classmethod
    def from_files(cls, model_path: Path, meta_path: Path) -> WaitTimePredictor:
        """Load model + metadata if present; never raises (a missing model means fallback)."""
        model = None
        if model_path.is_file():
            try:
                model = joblib.load(model_path)
            except Exception:  # corrupt or incompatible pickle: run without the model
                logger.exception("Could not load waiting-time model from %s", model_path)
        else:
            logger.warning("Waiting-time model not found at %s; using heuristic", model_path)

        meta: dict[str, Any] = {}
        if meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                logger.exception("Could not read model metadata from %s", meta_path)
        return cls(model, meta)

    @property
    def loaded(self) -> bool:
        return self._model is not None

    @property
    def model_name(self) -> str:
        return self.meta.get("model") or type(self._model).__name__

    def predict(self, inputs: Sequence[WaitInput]) -> list[float]:
        """Model predictions for all inputs in one ``predict`` call."""
        if self._model is None:
            raise ServiceUnavailableError("Model not loaded")
        if not inputs:
            return []
        frame = pd.DataFrame(
            [[getattr(item, feature) for feature in MODEL_FEATURES] for item in inputs],
            columns=list(MODEL_FEATURES),
        )
        return [_clean(value) for value in self._model.predict(frame)]

    def estimate(self, inputs: Sequence[WaitInput]) -> tuple[list[float], EstimateSource]:
        """Live-queue estimate: the model when available, otherwise the heuristic."""
        if self.loaded:
            try:
                return self.predict(inputs), "model"
            except Exception:
                logger.exception("Model prediction failed; falling back to heuristic")
        return [heuristic_wait(item) for item in inputs], "heuristic"

    def in_training_range(self, item: WaitInput) -> bool:
        ranges: dict[str, dict[str, float]] = self.meta.get("feature_ranges") or {}
        for feature in MODEL_FEATURES:
            bounds = ranges.get(feature)
            if bounds is None:
                continue
            value = getattr(item, feature)
            if not bounds.get("min", value) <= value <= bounds.get("max", value):
                return False
        # Training data couple queue length to staffing (load rule in model_meta.json).
        per_doctor = self.meta.get("max_queue_per_doctor")
        if per_doctor and item.queue_size > per_doctor * item.doctors_available:
            return False
        return True

    def info(self) -> dict[str, Any]:
        if not self.loaded:
            return {"loaded": False}
        info: dict[str, Any] = {key: self.meta.get(key) for key in _INFO_KEYS}
        info["loaded"] = True
        info["model"] = self.model_name
        if info["n_estimators"] is None:
            info["n_estimators"] = getattr(self._model, "n_estimators", None)
        importance = info["feature_importance"]
        if isinstance(importance, dict):
            info["feature_importance"] = [
                {"feature": feature, "importance": value} for feature, value in importance.items()
            ]
        return info


def predict_waiting_time(predictor: WaitTimePredictor, item: WaitInput) -> dict[str, Any]:
    """Explicit prediction for the What-if form (503 when no model is loaded)."""
    [predicted] = predictor.predict([item])
    return {
        "predicted_wait_min": predicted,
        "source": "model",
        "model": predictor.model_name,
        "in_training_range": predictor.in_training_range(item),
        "note": PREDICTION_NOTE,
    }
