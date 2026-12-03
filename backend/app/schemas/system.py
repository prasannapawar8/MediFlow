from __future__ import annotations

from pydantic import BaseModel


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
    created_at: str
