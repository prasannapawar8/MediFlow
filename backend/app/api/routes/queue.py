from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import AppSettings, DbConn, Predictor
from app.schemas.patient import Patient
from app.schemas.queue import DisplayBoard, QueueResponse
from app.services import queue_service, settings_service

router = APIRouter(tags=["queue"])


@router.get("/queue/{department}", response_model=QueueResponse)
def get_queue(department: str, conn: DbConn, predictor: Predictor) -> dict:
    return queue_service.get_queue(conn, predictor, department)


@router.post("/queue/{department}/call-next", response_model=Patient)
def call_next(department: str, conn: DbConn) -> dict:
    return queue_service.call_next(conn, department)


@router.get("/display", response_model=DisplayBoard)
def display(conn: DbConn, predictor: Predictor, settings: AppSettings) -> dict:
    return {
        **queue_service.display_board(conn, predictor),
        "hospital_name": settings_service.hospital_name(conn, settings),
    }
