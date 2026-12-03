from __future__ import annotations

import datetime as dt

from fastapi import APIRouter

from app.api.deps import DbConn, Razorpay
from app.schemas.appointment import Appointment, AppointmentCreate, AppointmentStatusUpdate
from app.schemas.common import Payment
from app.services import appointment_service

router = APIRouter(prefix="/appointments", tags=["appointments"])


@router.post("", response_model=Appointment, status_code=201)
def create_appointment(body: AppointmentCreate, conn: DbConn) -> dict:
    return appointment_service.create_appointment(conn, body)


@router.get("", response_model=list[Appointment])
def list_appointments(
    conn: DbConn,
    department: str | None = None,
    date: dt.date | None = None,
    status: str | None = None,
) -> list[dict]:
    return appointment_service.list_appointments(conn, department, date, status)


@router.put("/{appointment_id}/status", response_model=Appointment)
def update_status(appointment_id: int, body: AppointmentStatusUpdate, conn: DbConn) -> dict:
    return appointment_service.update_status(conn, appointment_id, body.status)


@router.post("/{appointment_id}/confirm-payment", response_model=Appointment)
def confirm_payment(
    appointment_id: int, body: Payment, conn: DbConn, razorpay: Razorpay
) -> dict:
    return appointment_service.confirm_payment(conn, appointment_id, body, razorpay)
