from __future__ import annotations

from pydantic import BaseModel

from app.schemas.patient import Patient


class QueueResponse(BaseModel):
    department: str
    avg_service_time: int
    doctors_available: int
    doctors_total: int
    waiting: list[Patient]
    called: list[Patient]
    in_consultation: list[Patient]


class ServingToken(BaseModel):
    token: str
    status: str


class DisplayDepartment(BaseModel):
    department: str
    now_serving: list[ServingToken]
    up_next: list[str]
    waiting: int
    estimated_wait_new_min: float


class DisplayBoard(BaseModel):
    server_time: str
    hospital_name: str
    departments: list[DisplayDepartment]
