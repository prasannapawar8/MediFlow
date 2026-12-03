from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, Field


class RegistrationOrder(BaseModel):
    purpose: Literal["registration"]
    department: str


class AppointmentOrder(BaseModel):
    purpose: Literal["appointment"]
    appointment_id: int


OrderCreate = Annotated[RegistrationOrder | AppointmentOrder, Field(discriminator="purpose")]


class PaymentOrder(BaseModel):
    order_id: str
    amount: int  # rupees
    currency: Literal["INR"]
    key_id: str
