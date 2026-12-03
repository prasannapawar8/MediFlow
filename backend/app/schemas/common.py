"""Reusable field types and validators shared by several resources."""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator

from app.core.constants import PaymentMethod

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
Mobile = Annotated[str, Field(pattern=r"^\+?[0-9]{10,15}$")]
GatewayId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]

_MOBILE_SEPARATORS = re.compile(r"[\s\-()\[\]]")


def clean_mobile(value: Any) -> Any:
    """Strip spaces, hyphens and brackets; the pattern check runs afterwards."""
    return _MOBILE_SEPARATORS.sub("", value) if isinstance(value, str) else value


class CounterPayment(BaseModel):
    """Cash, UPI or card collected at the desk; ``reference`` is e.g. a UPI UTR."""

    method: Literal[*PaymentMethod.COUNTER]
    reference: Annotated[str, StringConstraints(strip_whitespace=True, max_length=64)] | None = None

    @field_validator("reference")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        return value or None


class OnlinePayment(BaseModel):
    """A Razorpay checkout result; verified against the stored order before it is recorded."""

    method: Literal[PaymentMethod.ONLINE]
    razorpay_order_id: GatewayId
    razorpay_payment_id: GatewayId
    razorpay_signature: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1,
                                                         max_length=256)]


# The client never sends an amount: the server charges the department fee.
Payment = Annotated[CounterPayment | OnlinePayment, Field(discriminator="method")]
