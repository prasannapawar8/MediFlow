"""FastAPI application factory: API routers under /api, frontend served from /."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app.api.routes import appointments, doctors, patients, prediction, queue, system
from app.core.config import Settings, get_settings
from app.core.constants import APP_VERSION
from app.core.errors import DomainError
from app.db.schema import init_database
from app.services.prediction_service import WaitTimePredictor

ROUTERS = (system.router, patients.router, queue.router, doctors.router,
           appointments.router, prediction.router)


async def _domain_error_handler(_: Request, exc: DomainError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.message})


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        init_database(settings.db_path)
        app.state.predictor = WaitTimePredictor.from_files(
            settings.model_path, settings.model_meta_path
        )
        yield

    app = FastAPI(title="MediFlow API", version=APP_VERSION, lifespan=lifespan)
    app.state.settings = settings
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_exception_handler(DomainError, _domain_error_handler)
    for router in ROUTERS:
        app.include_router(router, prefix="/api")

    # Mounted last so it never shadows /api routes.
    if settings.frontend_dir.is_dir():
        app.mount("/", RevalidatingStaticFiles(directory=settings.frontend_dir, html=True), name="frontend")
    return app



class RevalidatingStaticFiles(StaticFiles):
    """Frontend files are revalidated on every load (ETag → cheap 304), so a new
    version is picked up immediately instead of after the browser's heuristic cache."""

    def file_response(self, *args: Any, **kwargs: Any) -> Response:
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "no-cache"
        return response


app = create_app()
