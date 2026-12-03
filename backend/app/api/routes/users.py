from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import DbConn
from app.api.security import CurrentUser
from app.schemas.user import StatusName, User, UserCreate, UserUpdate
from app.services import user_service

router = APIRouter(prefix="/users", tags=["users"])


@router.get("", response_model=list[User])
def list_users(conn: DbConn, status: Annotated[StatusName | None, Query()] = None) -> list[dict]:
    return user_service.list_users(conn, status)


@router.post("", response_model=User, status_code=201)
def create_user(body: UserCreate, conn: DbConn) -> dict:
    return user_service.create_user(conn, body)


@router.patch("/{user_id}", response_model=User)
def update_user(user_id: int, body: UserUpdate, admin: CurrentUser, conn: DbConn) -> dict:
    return user_service.update_user(conn, admin["id"], user_id, body)
