from __future__ import annotations

from fastapi import APIRouter
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app.api.deps import AppSettings, DbConn
from app.schemas.system import AppConfig, SettingsUpdate
from app.services import admin_service, settings_service

router = APIRouter(prefix="/admin", tags=["admin"])


@router.get(
    "/backup",
    response_class=FileResponse,
    responses={200: {"content": {"application/octet-stream": {}}}},
)
def backup(conn: DbConn) -> FileResponse:
    path = admin_service.create_backup(conn)
    return FileResponse(
        path,
        media_type="application/octet-stream",
        filename=admin_service.backup_filename(),
        background=BackgroundTask(path.unlink, missing_ok=True),
    )


@router.put("/settings", response_model=AppConfig)
def update_settings(body: SettingsUpdate, conn: DbConn, settings: AppSettings) -> dict:
    return settings_service.update(conn, settings, body)
