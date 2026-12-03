from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.deps import DbConn, Predictor, Razorpay
from app.schemas.common import Payment
from app.schemas.patient import Patient, PatientCreate
from app.services import patient_service

router = APIRouter(prefix="/patients", tags=["patients"])


@router.post("/register", response_model=Patient, status_code=201)
def register_patient(
    body: PatientCreate, conn: DbConn, predictor: Predictor, razorpay: Razorpay
) -> dict:
    return patient_service.register(conn, predictor, body, razorpay)


@router.get("", response_model=list[Patient])
def list_patients(
    conn: DbConn,
    predictor: Predictor,
    department: str | None = None,
    status: str | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
) -> list[dict]:
    return patient_service.list_patients(conn, predictor, department, status, limit)


@router.get("/{token}", response_model=Patient)
def get_patient(token: str, conn: DbConn, predictor: Predictor) -> dict:
    return patient_service.get_patient(conn, predictor, token)


@router.post("/{token}/confirm-payment", response_model=Patient)
def confirm_payment(
    token: str, body: Payment, conn: DbConn, predictor: Predictor, razorpay: Razorpay
) -> dict:
    return patient_service.confirm_payment(conn, predictor, token, body, razorpay)


@router.post("/{token}/start", response_model=Patient)
def start_consultation(token: str, conn: DbConn) -> dict:
    return patient_service.start_consultation(conn, token)


@router.post("/{token}/complete", response_model=Patient)
def complete_consultation(token: str, conn: DbConn) -> dict:
    return patient_service.complete_consultation(conn, token)
