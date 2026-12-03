"""FastAPI application factory: API routers under /api, frontend served from /.

Every API router is included with the same ``authorize`` dependency (CSRF header, session, role
table in ``app.core.permissions``), so no route can be added without passing through it.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from app.api.middleware import SecurityHeadersMiddleware
from app.api.routes import (
    admin,
    appointments,
    auth,
    doctors,
    patients,
    payments,
    prediction,
    queue,
    system,
    users,
)
from app.api.security import CSRF_HEADER, authorize
from app.core.config import Settings, get_settings
from app.core.constants import APP_VERSION
from app.core.errors import DomainError
from app.core.logging_setup import configure_logging
from app.core.permissions import API_PREFIX
from app.core.security import LoginThrottle
from app.db.schema import init_database
from app.db.seed import bootstrap
from app.services.prediction_service import WaitTimePredictor

ROUTERS = (system.router, patients.router, queue.router, doctors.router,
           appointments.router, payments.router, prediction.router, auth.router, users.router,
           admin.router)

API_DOCS_URL = f"{API_PREFIX}/docs"


async def _domain_error_handler(_: Request, exc: DomainError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code, content={"detail": exc.message}, headers=exc.headers
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        init_database(settings.db_path)
        app.state.predictor = WaitTimePredictor.from_files(
            settings.model_path, settings.model_meta_path
        )
        bootstrap(settings, app.state.predictor)
        yield

    docs = settings.api_docs_enabled
    app = FastAPI(
        title="MediFlow API",
        version=APP_VERSION,
        lifespan=lifespan,
        openapi_url=f"{API_PREFIX}/openapi.json" if docs else None,
        docs_url=API_DOCS_URL if docs else None,
        redoc_url=None,
        swagger_ui_oauth2_redirect_url=None,
    )
    app.state.settings = settings
    app.state.login_throttle = LoginThrottle()
    app.add_middleware(
        SecurityHeadersMiddleware,
        hsts=settings.secure_cookies,
        csp_exempt_paths=frozenset({API_DOCS_URL}),
    )
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Content-Type", CSRF_HEADER],
    )
    app.add_exception_handler(DomainError, _domain_error_handler)
    for router in ROUTERS:
        app.include_router(router, prefix=API_PREFIX, dependencies=[Depends(authorize)])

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
