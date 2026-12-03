from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.constants import GENDERS, Priority
from app.schemas.common import Mobile, Name, Payment, clean_mobile

Gender = Literal[*GENDERS]
PriorityLevel = Literal[*Priority.ALL]


class PatientCreate(BaseModel):
    name: Name
    age: Annotated[int, Field(ge=0, le=120)]
    gender: Gender
    mobile: Mobile
    place: Name
    department: str
    priority: PriorityLevel = Priority.NORMAL
    payment: Payment | None = None  # None = pay later

    _clean_mobile = field_validator("mobile", mode="before")(clean_mobile)


class Patient(BaseModel):
    id: int
    token: str
    name: str
    age: int | None
    gender: str | None
    mobile: str | None
    place: str | None
    department: str
    priority: str
    status: str
    registered_at: str | None
    called_at: str | None
    started_at: str | None
    completed_at: str | None
    payment_id: str | None  # receipt number, e.g. RCPT-20261203-0007
    amount_paid: int | None
    payment_method: str | None
    payment_ref: str | None
    paid_at: str | None
    estimate_at_registration_min: float | None  # the estimate printed on the ticket
    queue_position: int | None = None
    estimated_wait_min: float | None = None
    estimate_source: Literal["model", "heuristic"] | None = None
