from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import Predictor
from app.schemas.prediction import PredictionRequest, PredictionResponse
from app.services.prediction_service import WaitInput, predict_waiting_time

router = APIRouter(tags=["prediction"])


@router.post("/predict-waiting-time", response_model=PredictionResponse)
def predict(body: PredictionRequest, predictor: Predictor) -> dict:
    return predict_waiting_time(predictor, WaitInput(**body.model_dump()))
