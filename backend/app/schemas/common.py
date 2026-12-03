"""Reusable field types and validators shared by several resources."""

from __future__ import annotations

import re
from typing import Annotated, Any

from pydantic import BaseModel, Field, StringConstraints

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
PaymentId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Money = Annotated[int, Field(ge=0)]
Mobile = Annotated[str, Field(pattern=r"^\+?[0-9]{10,15}$")]

_MOBILE_SEPARATORS = re.compile(r"[\s\-()\[\]]")


def clean_mobile(value: Any) -> Any:
    """Strip spaces, hyphens and brackets; the pattern check runs afterwards."""
    return _MOBILE_SEPARATORS.sub("", value) if isinstance(value, str) else value


class PaymentConfirm(BaseModel):
    payment_id: PaymentId
    amount: Money
