from __future__ import annotations

from pydantic import BaseModel

from app.schemas.common import Name


class DoctorCreate(BaseModel):
    name: Name
    department: str
    qualification: Name


class AvailabilityUpdate(BaseModel):
    available: bool


class Doctor(BaseModel):
    id: int
    name: str
    department: str
    qualification: str
    available: bool
