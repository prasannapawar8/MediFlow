from __future__ import annotations

from fastapi import APIRouter

from app.api.deps import DbConn, Razorpay
from app.schemas.payment import OrderCreate, PaymentOrder
from app.services import payment_service

router = APIRouter(prefix="/payments", tags=["payments"])


@router.post("/order", response_model=PaymentOrder)
def create_order(body: OrderCreate, conn: DbConn, razorpay: Razorpay) -> dict:
    return payment_service.create_order(conn, razorpay, body)
