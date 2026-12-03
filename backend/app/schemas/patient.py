from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.constants import GENDERS, Priority
from app.schemas.common import Mobile, Money, Name, PaymentId, clean_mobile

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
    payment_id: PaymentId | None = None
    amount_paid: Money | None = None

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
    payment_id: str | None
    amount_paid: int | None
    queue_position: int | None = None
    estimated_wait_min: float | None = None
    estimate_source: Literal["model", "heuristic"] | None = None
