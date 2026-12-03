from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, Field


class PredictionRequest(BaseModel):
    queue_size: Annotated[int, Field(ge=0, le=500)]
    avg_service_time: Annotated[float, Field(gt=0, le=240)]
    hour_of_day: Annotated[int, Field(ge=0, le=23)]
    doctors_available: Annotated[int, Field(ge=1, le=100)]


class PredictionResponse(BaseModel):
    predicted_wait_min: float
    source: Literal["model"]
    model: str
    in_training_range: bool
    note: str


class FeatureImportance(BaseModel):
    feature: str
    importance: float


class FeatureRange(BaseModel):
    min: float
    max: float


class LiveAccuracy(BaseModel):
    """Ticket estimate vs real wait (called_at − registered_at) over a rolling window."""

    samples: int
    mae_min: float | None
    window_days: int


class ModelInfo(BaseModel):
    loaded: bool
    model: str | None = None
    n_estimators: int | None = None
    trained_at: str | None = None
    dataset: str | None = None
    n_samples: int | None = None
    train_size: int | None = None
    test_size: int | None = None
    metrics: dict[str, float] | None = None
    feature_importance: list[FeatureImportance] | None = None
    feature_ranges: dict[str, FeatureRange] | None = None
    max_queue_per_doctor: int | None = None
    load_rule: str | None = None
    real_samples: int | None = None  # hospital visits in the training data (train_model.py --db)
    live: LiveAccuracy | None = None
    note: str | None = None
