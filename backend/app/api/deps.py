"""Typed FastAPI dependencies shared by all routers."""

from __future__ import annotations

import sqlite3
from typing import Annotated

from fastapi import Depends, Request

from app.db.connection import get_db
from app.services.prediction_service import WaitTimePredictor


def get_predictor(request: Request) -> WaitTimePredictor:
    return request.app.state.predictor


DbConn = Annotated[sqlite3.Connection, Depends(get_db)]
Predictor = Annotated[WaitTimePredictor, Depends(get_predictor)]
