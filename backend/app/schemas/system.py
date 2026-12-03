from __future__ import annotations

from typing import Annotated

from pydantic import BaseModel, StringConstraints


class Health(BaseModel):
    status: str
    version: str
    model_loaded: bool
    server_time: str


class DepartmentInfo(BaseModel):
    name: str
    consultation_fee: int
    appointment_fee: int
    avg_service_time: int
    doctors_total: int
    doctors_available: int
    waiting: int
    estimated_wait_new_min: float


class DepartmentLoad(BaseModel):
    department: str
    waiting: int
    in_consultation: int


class HourlyCount(BaseModel):
    hour: int
    count: int


class Stats(BaseModel):
    waiting: int
    called: int
    in_consultation: int
    completed_today: int
    registered_today: int
    appointments_today: int
    revenue_today: int
    avg_wait_today_min: float | None
    doctors_available: int
    doctors_total: int
    by_department: list[DepartmentLoad]
    hourly_registrations: list[HourlyCount]


class ActivityEntry(BaseModel):
    id: int
    type: str
    message: str
    token: str | None
    actor: str | None
    created_at: str


class DemoAccount(BaseModel):
    username: str
    password: str
    role: str


class PaymentsConfig(BaseModel):
    counter_methods: list[str]
    upi_id: str | None
    upi_payee: str
    online: bool
    razorpay_key_id: str | None


class AppConfig(BaseModel):
    hospital_name: str
    version: str
    environment: str
    demo_mode: bool
    demo_accounts: list[DemoAccount]
    allow_signup: bool
    needs_setup: bool
    payments: PaymentsConfig


class SettingsUpdate(BaseModel):
    hospital_name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)
    ] | None = None
    allow_signup: bool | None = None
