from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import DbConn
from app.schemas.doctor import AvailabilityUpdate, Doctor, DoctorCreate
from app.services import doctor_service

router = APIRouter(prefix="/doctors", tags=["doctors"])


@router.get("", response_model=list[Doctor])
def list_doctors(conn: DbConn, department: str | None = None) -> list[dict]:
    return doctor_service.list_doctors(conn, department)


@router.post("", response_model=Doctor, status_code=201)
def create_doctor(body: DoctorCreate, conn: DbConn) -> dict:
    return doctor_service.create_doctor(conn, body)


@router.put("/{doctor_id}/availability", response_model=Doctor)
def set_availability(doctor_id: int, body: AvailabilityUpdate, conn: DbConn) -> dict:
    return doctor_service.set_availability(conn, doctor_id, body.available)
