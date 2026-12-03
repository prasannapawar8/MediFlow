"""Staff accounts, setup and sign-in requests."""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, Field, StringConstraints

from app.core.constants import Role, UserStatus
from app.schemas.common import Name


def _normalise_username(value: object) -> object:
    return value.strip().lower() if isinstance(value, str) else value


def _check_password_strength(value: str) -> str:
    if not any(c.isalpha() for c in value) or not any(c.isdigit() for c in value):
        raise ValueError("Password must contain at least one letter and one digit")
    return value


# 3–32 chars, lowercase a-z 0-9 . _ -, starts with a letter (input is lower-cased first).
Username = Annotated[
    str, BeforeValidator(_normalise_username), Field(pattern=r"^[a-z][a-z0-9._-]{2,31}$")
]
Password = Annotated[
    str, Field(min_length=8, max_length=128), AfterValidator(_check_password_strength)
]
HospitalName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
RoleName = Literal[*Role.ALL]
StatusName = Literal[*UserStatus.ALL]


class User(BaseModel):
    id: int
    username: str
    full_name: str
    role: str
    department: str | None
    status: str
    must_change_password: bool
    created_at: str
    last_login_at: str | None


class UserEnvelope(BaseModel):
    user: User


class SetupStatus(BaseModel):
    needs_setup: bool


class SetupRequest(BaseModel):
    hospital_name: HospitalName
    full_name: Name
    username: Username
    password: Password


class LoginRequest(BaseModel):
    # Not pattern-checked: a malformed username is just a wrong username (401).
    username: Annotated[str, BeforeValidator(_normalise_username), Field(max_length=64)]
    password: Annotated[str, Field(max_length=128)]


class SignupRequest(BaseModel):
    full_name: Name
    username: Username
    password: Password
    role: Literal[*Role.SELF_SIGNUP]
    department: str | None = None


class ChangePasswordRequest(BaseModel):
    current_password: Annotated[str, Field(max_length=128)]
    new_password: Password


class UserCreate(BaseModel):
    full_name: Name
    username: Username
    password: Password
    role: RoleName
    department: str | None = None


class UserUpdate(BaseModel):
    """Every field optional; only the fields sent are changed."""

    full_name: Name | None = None
    role: RoleName | None = None
    department: str | None = None
    status: StatusName | None = None
    password: Password | None = None
