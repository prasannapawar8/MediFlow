from __future__ import annotations

import datetime as dt
from typing import Annotated

from pydantic import BaseModel, Field, StringConstraints, field_validator

from app.schemas.common import Mobile, Name, Payment, clean_mobile

Time24 = Annotated[str, Field(pattern=r"^([01][0-9]|2[0-3]):[0-5][0-9]$")]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class AppointmentCreate(BaseModel):
    patient_name: Name
    mobile: Mobile
    department: str
    doctor_id: int | None = None
    date: dt.date
    time: Time24
    reason: Reason | None = None
    payment: Payment | None = None  # given → the appointment is created Confirmed

    _clean_mobile = field_validator("mobile", mode="before")(clean_mobile)


class AppointmentStatusUpdate(BaseModel):
    # Plain str on purpose: an unknown status is a business-rule error (400), not a 422.
    status: str


class Appointment(BaseModel):
    id: int
    patient_name: str
    mobile: str | None
    department: str
    doctor_id: int | None
    doctor_name: str | None
    date: str
    time: str
    reason: str | None
    status: str
    fee: int | None
    payment_id: str | None
    amount_paid: int | None
    payment_method: str | None
    payment_ref: str | None
    paid_at: str | None
    created_at: str | None
