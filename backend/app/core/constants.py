"""Domain constants — the single source of truth for departments, fees and statuses."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final


@dataclass(frozen=True, slots=True)
class Department:
    name: str
    consultation_fee: int  # rupees
    avg_service_time: int  # minutes per consultation

    @property
    def appointment_fee(self) -> int:
        """Appointment fee is fixed at twice the consultation fee."""
        return self.consultation_fee * 2


DEPARTMENTS: Final[tuple[Department, ...]] = (
    Department("General Medicine", 300, 10),
    Department("Cardiology", 600, 20),
    Department("Orthopedics", 500, 15),
    Department("Dermatology", 400, 12),
    Department("Pediatrics", 350, 12),
    Department("Neurology", 700, 25),
    Department("ENT", 450, 10),
)

DEPARTMENTS_BY_NAME: Final[dict[str, Department]] = {d.name: d for d in DEPARTMENTS}

# Doctors created when the database is first initialised (2 + 2 + 1 × 5 = 9).
DEFAULT_DOCTORS: Final[tuple[tuple[str, str, str], ...]] = (
    ("Dr. Anil Deshmukh", "General Medicine", "MBBS, MD (Medicine)"),
    ("Dr. Sneha Joshi", "General Medicine", "MBBS, DNB (Family Medicine)"),
    ("Dr. Meera Kulkarni", "Cardiology", "MBBS, MD, DM (Cardiology)"),
    ("Dr. Rohan Mehta", "Cardiology", "MBBS, MD, DM (Cardiology)"),
    ("Dr. Vikram Shinde", "Orthopedics", "MBBS, MS (Ortho)"),
    ("Dr. Priya Nair", "Dermatology", "MBBS, MD (Dermatology)"),
    ("Dr. Kavita Rao", "Pediatrics", "MBBS, MD (Pediatrics)"),
    ("Dr. Sanjay Gupta", "Neurology", "MBBS, MD, DM (Neurology)"),
    ("Dr. Farhan Shaikh", "ENT", "MBBS, MS (ENT)"),
)


class PatientStatus:
    WAITING: Final = "Waiting"
    CALLED: Final = "Called"
    IN_CONSULTATION: Final = "In Consultation"
    COMPLETED: Final = "Completed"
    ALL: Final = (WAITING, CALLED, IN_CONSULTATION, COMPLETED)


class Priority:
    NORMAL: Final = "Normal"
    EMERGENCY: Final = "Emergency"
    ALL: Final = (NORMAL, EMERGENCY)


class AppointmentStatus:
    SCHEDULED: Final = "Scheduled"
    CONFIRMED: Final = "Confirmed"
    COMPLETED: Final = "Completed"
    CANCELLED: Final = "Cancelled"
    ALL: Final = (SCHEDULED, CONFIRMED, COMPLETED, CANCELLED)


class PaymentMethod:
    CASH: Final = "cash"
    UPI: Final = "upi"
    CARD: Final = "card"
    ONLINE: Final = "online"  # Razorpay, verified server-side
    COUNTER: Final = (CASH, UPI, CARD)
    ALL: Final = (*COUNTER, ONLINE)


GENDERS: Final = ("Male", "Female", "Other")

# Model input order — must match ml/train_model.py.
MODEL_FEATURES: Final = ("queue_size", "avg_service_time", "hour_of_day", "doctors_available")

class Role:
    ADMIN: Final = "admin"
    RECEPTION: Final = "reception"
    DOCTOR: Final = "doctor"
    ALL: Final = (ADMIN, RECEPTION, DOCTOR)
    SELF_SIGNUP: Final = (RECEPTION, DOCTOR)  # never admin


class UserStatus:
    ACTIVE: Final = "active"
    PENDING: Final = "pending"  # self-signup awaiting admin approval
    DISABLED: Final = "disabled"
    ALL: Final = (ACTIVE, PENDING, DISABLED)


# username, password, full name, role, department — created by DEMO_MODE and `seed --demo`.
DEMO_ACCOUNTS: Final[tuple[tuple[str, str, str, str, str | None], ...]] = (
    ("admin", "Admin@123", "Demo Administrator", Role.ADMIN, None),
    ("reception", "Reception@123", "Demo Receptionist", Role.RECEPTION, None),
    ("doctor", "Doctor@123", "Dr. Demo Cardiologist", Role.DOCTOR, "Cardiology"),
)

APP_VERSION: Final = "4.0.0"
