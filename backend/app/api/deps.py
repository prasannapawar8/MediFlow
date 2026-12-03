"""Typed FastAPI dependencies shared by all routers."""

from __future__ import annotations

import sqlite3
from typing import Annotated

from fastapi import Cookie, Depends, Request

from app.core.config import Settings
from app.core.security import SESSION_COOKIE, LoginThrottle
from app.db.connection import get_db
from app.services.payment_service import RazorpayConfig
from app.services.prediction_service import WaitTimePredictor


def get_predictor(request: Request) -> WaitTimePredictor:
    return request.app.state.predictor


DbConn = Annotated[sqlite3.Connection, Depends(get_db)]
Predictor = Annotated[WaitTimePredictor, Depends(get_predictor)]


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_login_throttle(request: Request) -> LoginThrottle:
    return request.app.state.login_throttle


AppSettings = Annotated[Settings, Depends(get_app_settings)]
Throttle = Annotated[LoginThrottle, Depends(get_login_throttle)]
SessionToken = Annotated[str | None, Cookie(alias=SESSION_COOKIE, include_in_schema=False)]


def get_razorpay(request: Request) -> RazorpayConfig:
    return RazorpayConfig.from_settings(request.app.state.settings)


Razorpay = Annotated[RazorpayConfig, Depends(get_razorpay)]
