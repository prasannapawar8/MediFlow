from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import DbConn, Predictor
from app.core.constants import APP_VERSION
from app.schemas.prediction import ModelInfo
from app.schemas.system import ActivityEntry, DepartmentInfo, Health, Stats
from app.services import activity_service, queue_service, stats_service
from app.services.common import now_iso

router = APIRouter(tags=["system"])


@router.get("/health", response_model=Health)
def health(predictor: Predictor) -> dict:
    return {
        "status": "ok",
        "version": APP_VERSION,
        "model_loaded": predictor.loaded,
        "server_time": now_iso(),
    }


@router.get("/departments", response_model=list[DepartmentInfo])
def departments(conn: DbConn, predictor: Predictor) -> list[dict]:
    return queue_service.department_overview(conn, predictor)


@router.get("/stats", response_model=Stats)
def stats(conn: DbConn) -> dict:
    return stats_service.get_stats(conn)


@router.get("/activity", response_model=list[ActivityEntry])
def activity(conn: DbConn, limit: Annotated[int, Query(ge=1, le=100)] = 20) -> list[dict]:
    return activity_service.recent(conn, limit)


@router.get("/model/info", response_model=ModelInfo)
def model_info(predictor: Predictor) -> dict:
    return predictor.info()
