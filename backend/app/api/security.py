"""Request-level security: CSRF header, session lookup and the role check for every API route.

:func:`authorize` is attached once, to every API router, in ``main.py``. It reads the matched
route template from the request scope and looks it up in ``app.core.permissions`` — routes never
check roles themselves.
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Final

from fastapi import Depends, Request, Response
from starlette.concurrency import run_in_threadpool

from app.api.deps import DbConn
from app.core import permissions
from app.core.config import Settings
from app.core.errors import NotAuthenticatedError, PermissionDeniedError
from app.core.security import SESSION_COOKIE
from app.services import auth_service
from app.services.activity_service import current_actor

logger = logging.getLogger("mediflow.security")

SAFE_METHODS: Final = frozenset({"GET", "HEAD", "OPTIONS"})
CSRF_HEADER: Final = "X-Requested-With"
CSRF_VALUE: Final = "MediFlow"


def route_template(request: Request) -> str:
    """Path template of the matched route, e.g. ``/api/patients/{token}/start``.

    Older FastAPI copies included routes with the ``/api`` prefix applied; newer versions include
    routers lazily and put the router-local route (``/patients/{token}/start``) in the scope.
    """
    template: str = request.scope["route"].path_format
    if template.startswith(permissions.API_PREFIX + "/"):
        return template
    return permissions.API_PREFIX + template


async def authorize(request: Request, conn: DbConn) -> None:
    """CSRF guard, then public route → pass, else session (401) and role (403) checks.

    Async on purpose: the actor ContextVar set here lives in the request task, so the sync
    endpoint (run in the threadpool with a copy of this context) sees it when it logs activity.
    ``conn`` is the request's cached ``get_db`` connection, shared with the endpoint.
    """
    if request.method not in SAFE_METHODS and request.headers.get(CSRF_HEADER) != CSRF_VALUE:
        raise PermissionDeniedError("Missing X-Requested-With header")

    route = (request.method, route_template(request))
    current_actor.set(None)
    if permissions.is_public(route):
        return

    user = await run_in_threadpool(
        auth_service.user_for_token, conn, request.cookies.get(SESSION_COOKIE)
    )
    if user is None:
        raise NotAuthenticatedError("Not signed in")
    request.state.user = user
    current_actor.set(user["full_name"])
    if user["role"] not in permissions.allowed_roles(route):
        if route not in permissions.ROUTE_ROLES:
            logger.warning("Route %s %s is missing from the permission table", *route)
        raise PermissionDeniedError(f"Your role ({user['role']}) cannot do this")


async def get_current_user(request: Request) -> dict[str, Any]:
    """The user resolved by :func:`authorize` (signed-in routes only)."""
    return request.state.user


CurrentUser = Annotated[dict[str, Any], Depends(get_current_user)]


def client_ip(request: Request) -> str:
    """Peer address (run uvicorn with ``--proxy-headers`` behind a reverse proxy)."""
    return request.client.host if request.client else "unknown"


def set_session_cookie(response: Response, settings: Settings, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE, token, max_age=settings.session_hours * 3600, path="/",
        secure=settings.secure_cookies, httponly=True, samesite="lax",
    )


def clear_session_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        SESSION_COOKIE, path="/", secure=settings.secure_cookies, httponly=True, samesite="lax"
    )
