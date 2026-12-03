from __future__ import annotations

from fastapi import APIRouter, Request, Response

from app.api.deps import AppSettings, DbConn, SessionToken, Throttle
from app.api.security import CurrentUser, clear_session_cookie, client_ip, set_session_cookie
from app.schemas.user import (
    ChangePasswordRequest,
    LoginRequest,
    SetupRequest,
    SetupStatus,
    SignupRequest,
    UserEnvelope,
)
from app.services import auth_service, user_service

router = APIRouter(tags=["auth"])


@router.get("/setup/status", response_model=SetupStatus)
def setup_status(conn: DbConn) -> dict:
    return {"needs_setup": user_service.count_users(conn) == 0}


@router.post("/setup", response_model=UserEnvelope, status_code=201)
def setup(body: SetupRequest, conn: DbConn, settings: AppSettings, response: Response) -> dict:
    user, token = auth_service.setup(conn, settings, body)
    set_session_cookie(response, settings, token)
    return {"user": user}


@router.post("/auth/login", response_model=UserEnvelope)
def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    conn: DbConn,
    settings: AppSettings,
    throttle: Throttle,
) -> dict:
    user, token = auth_service.login(
        conn, settings, throttle, body.username, body.password, client_ip(request)
    )
    set_session_cookie(response, settings, token)
    return {"user": user}


@router.post("/auth/signup", response_model=UserEnvelope, status_code=201)
def signup(body: SignupRequest, conn: DbConn, settings: AppSettings) -> dict:
    return {"user": auth_service.signup(conn, settings, body)}


@router.post("/auth/logout", status_code=204)
def logout(conn: DbConn, settings: AppSettings, token: SessionToken = None) -> Response:
    auth_service.logout(conn, token)
    response = Response(status_code=204)
    clear_session_cookie(response, settings)
    return response


@router.get("/auth/me", response_model=UserEnvelope)
def me(user: CurrentUser) -> dict:
    return {"user": user}


@router.post("/auth/change-password", status_code=204)
def change_password(
    body: ChangePasswordRequest, user: CurrentUser, conn: DbConn, token: SessionToken = None
) -> Response:
    auth_service.change_password(conn, user["id"], token, body)
    return Response(status_code=204)
