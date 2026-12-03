"""Demo dataset: a week of simulated outpatient days, today's live queue, appointments and staff.

Everything goes through the service layer (with a backdated clock), so tokens, receipts, ticket
estimates, status timestamps and the activity log are exactly what real use would produce.

How a day is simulated, per department:
  * arrivals follow a typical OPD profile (morning peak 10–12, evening peak 17–19);
  * doctors start at 09:15 (the desk opens at 08:30) and break for lunch 13:30-14:15;
  * when a doctor is free, the next patient is called in queue order (Emergency first, then
    registration order — the same rule as ``call-next``), walks in 1–4 min later, and is seen for
    the department's average consultation time ± a realistic spread;
  * past days run until everyone is seen; today stops at "now", so patients are left waiting,
    called and in consultation, and a short burst of recent arrivals keeps the live board busy.

The random generator is seeded, so the same day always produces the same demo.
"""

from __future__ import annotations

import random
import secrets
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime, time as Time, timedelta

from app.core.constants import DEPARTMENTS, PaymentMethod, Priority, Role, UserStatus
from app.core.security import hash_password
from app.db.connection import transaction
from app.schemas.appointment import AppointmentCreate
from app.schemas.common import CounterPayment
from app.schemas.doctor import DoctorCreate
from app.schemas.patient import PatientCreate
from app.services import (
    appointment_service,
    doctor_service,
    patient_service,
    queue_service,
    user_service,
)
from app.services.activity_service import current_actor
from app.services.common import clock_at
from app.services.prediction_service import WaitInput, WaitTimePredictor

HISTORY_DAYS = 6
OPEN, CLOSE = Time(8, 30), Time(19, 30)  # registration desk hours
OPD_START = Time(9, 15)  # doctors start seeing patients (a queue builds from 08:30)
LUNCH = (Time(13, 30), Time(14, 15))  # OPD lunch break

# Patients per normal day, and the extra arrivals in the last ~50 minutes of today.
DAILY_VOLUME = {
    "General Medicine": 34, "Cardiology": 14, "Orthopedics": 16, "Dermatology": 15,
    "Pediatrics": 19, "Neurology": 8, "ENT": 18,
}
TODAY_BURST = {
    "General Medicine": 9, "Cardiology": 5, "Orthopedics": 5, "Dermatology": 4,
    "Pediatrics": 5, "Neurology": 3, "ENT": 4,
}
# Relative arrival weight per hour of the day (OPD morning and evening peaks).
HOUR_WEIGHT = {8: 3, 9: 7, 10: 10, 11: 10, 12: 7, 13: 4, 14: 4, 15: 5, 16: 6, 17: 8, 18: 7, 19: 3}

EXTRA_DOCTORS = (
    ("Dr. Nitin Pawar", "Orthopedics", "MBBS, MS (Ortho)"),
    ("Dr. Ayesha Khan", "Pediatrics", "MBBS, DCH, MD (Pediatrics)"),
)
OFF_DUTY_TODAY = "Dr. Rohan Mehta"  # one cardiologist on leave today: a realistic board

RECEPTIONISTS = ("Demo Receptionist", "Asha Patil")

# username, full name, role, department, status, last login (days ago, or None)
EXTRA_STAFF = (
    ("asha", "Asha Patil", Role.RECEPTION, None, UserStatus.ACTIVE, 0),
    ("rohan.k", "Rohan Kulkarni", Role.RECEPTION, None, UserStatus.ACTIVE, 1),
    ("dr.anil", "Dr. Anil Deshmukh", Role.DOCTOR, "General Medicine", UserStatus.ACTIVE, 0),
    ("dr.kavita", "Dr. Kavita Rao", Role.DOCTOR, "Pediatrics", UserStatus.ACTIVE, 2),
    ("dr.sanjay", "Dr. Sanjay Gupta", Role.DOCTOR, "Neurology", UserStatus.ACTIVE, 1),
    ("ganesh.m", "Ganesh More", Role.RECEPTION, None, UserStatus.DISABLED, 30),
    ("sneha.p", "Sneha Patil", Role.RECEPTION, None, UserStatus.PENDING, None),
    ("dr.imran", "Dr. Imran Shaikh", Role.DOCTOR, "ENT", UserStatus.PENDING, None),
)

MALE = ("Rahul", "Amit", "Suresh", "Vikas", "Arjun", "Rohit", "Sanjay", "Karan", "Manoj", "Nikhil",
        "Prakash", "Ganesh", "Mahesh", "Sachin", "Ajay", "Deepak", "Yash", "Omkar", "Tushar", "Vivek",
        "Harsh", "Siddharth", "Aditya", "Pranav", "Kunal", "Ravi", "Sunil", "Anil", "Imran", "Farhan")
FEMALE = ("Anjali", "Neha", "Pooja", "Sunita", "Meena", "Kavya", "Lakshmi", "Priya", "Sneha", "Divya",
          "Ritu", "Swati", "Pallavi", "Aarti", "Shweta", "Komal", "Rupali", "Vaishali", "Manisha", "Asha",
          "Nisha", "Rekha", "Seema", "Gauri", "Tanvi", "Sakshi", "Ayesha", "Fatima", "Shraddha", "Madhuri")
CHILD_MALE = ("Ishaan", "Aarav", "Vihaan", "Reyansh", "Atharv", "Kabir", "Shaurya", "Arnav")
CHILD_FEMALE = ("Anaya", "Myra", "Saanvi", "Ira", "Aadhya", "Kiara", "Navya", "Pari")
SURNAMES = ("Patil", "Deshmukh", "Joshi", "Kulkarni", "Pawar", "Chavan", "Jadhav", "Shinde", "More",
            "Gaikwad", "Bhosale", "Sawant", "Iyer", "Nair", "Reddy", "Sharma", "Verma", "Gupta", "Singh",
            "Yadav", "Shaikh", "Khan", "Mehta", "Agarwal", "Kapoor", "Menon", "Pillai", "Rao", "Naik", "Kadam")
PLACES = ("Pune", "Pune", "Pune", "Pimpri", "Chinchwad", "Hadapsar", "Kothrud", "Wakad", "Hinjewadi",
          "Mumbai", "Thane", "Nashik", "Satara", "Kolhapur", "Ahmednagar", "Solapur", "Baramati", "Lonavala")
AGE_RANGE = {"Pediatrics": (1, 14), "Cardiology": (38, 82), "Neurology": (22, 76)}
APPOINTMENT_REASONS = {
    "General Medicine": ("Fever and cough", "Diabetes review", "BP check-up", "Annual health check"),
    "Cardiology": ("Follow-up after ECG", "Chest pain review", "Echo report discussion", "BP management"),
    "Orthopedics": ("Knee pain review", "Back pain", "Fracture follow-up", "Shoulder stiffness"),
    "Dermatology": ("Skin allergy", "Acne treatment", "Hair fall consultation", "Eczema follow-up"),
    "Pediatrics": ("Vaccination", "Growth check-up", "Fever follow-up", "Nutrition advice"),
    "Neurology": ("Migraine review", "Numbness in hands", "Sleep issues", "Seizure follow-up"),
    "ENT": ("Ear pain", "Sinus review", "Hearing test results", "Tonsillitis follow-up"),
}
SLOTS = tuple(f"{h:02d}:{m:02d}" for h in range(9, 19) for m in (0, 30))


@dataclass
class _Visit:
    department: str
    arrival: datetime
    priority: str
    name: str
    age: int
    gender: str
    place: str
    payment: str | None  # PaymentMethod, or None = pays later
    events: list[tuple[datetime, str]] = field(default_factory=list)  # (moment, call|start|complete)


class _MemoPredictor(WaitTimePredictor):
    """Same model, with answers remembered per input. A simulated week asks the same few hundred
    questions thousands of times; this keeps a cold start (e.g. a free host waking up) quick."""

    def __init__(self, base: WaitTimePredictor) -> None:
        super().__init__(base._model, base.meta)  # noqa: SLF001 — same package, read-only reuse
        self._memo: dict[WaitInput, float] = {}

    def predict(self, inputs):  # type: ignore[override]
        missing = [item for item in dict.fromkeys(inputs) if item not in self._memo]
        if missing:
            self._memo.update(zip(missing, super().predict(missing)))
        return [self._memo[item] for item in inputs]


@contextmanager
def _acting_as(name: str | None) -> Iterator[None]:
    """Record activity under a staff member's name, as a signed-in request would."""
    token = current_actor.set(name)
    try:
        yield
    finally:
        current_actor.reset(token)


def _person(rng: random.Random, department: str) -> tuple[str, int, str]:
    low, high = AGE_RANGE.get(department, (16, 72))
    age = rng.randint(low, high)
    gender = rng.choice(("Male", "Female"))
    if age < 15:
        first = rng.choice(CHILD_MALE if gender == "Male" else CHILD_FEMALE)
    else:
        first = rng.choice(MALE if gender == "Male" else FEMALE)
    return f"{first} {rng.choice(SURNAMES)}", age, gender


def _arrival_times(rng: random.Random, count: int, start: datetime, end: datetime) -> list[datetime]:
    """``count`` arrival times in [start, end), weighted by the OPD hour profile."""
    span = (end - start).total_seconds()
    if span <= 0:
        return []
    times: list[datetime] = []
    while len(times) < count:
        candidate = start + timedelta(seconds=rng.uniform(0, span))
        if rng.random() * 10 < HOUR_WEIGHT.get(candidate.hour, 2):  # rejection sampling
            times.append(candidate.replace(microsecond=0))
    return sorted(times)


def _simulate(visits: list[_Visit], doctors: int, avg_minutes: int, rng: random.Random,
              opd_start: datetime, cutoff: datetime | None) -> None:
    """Queue simulation for one department-day; fills ``visit.events`` (cut at ``cutoff``)."""
    pending = sorted(visits, key=lambda v: v.arrival)
    if not pending:
        return
    lunch_from, lunch_to = (datetime.combine(opd_start.date(), t) for t in LUNCH)
    free_at = [opd_start + timedelta(minutes=rng.uniform(0, 12)) for _ in range(max(1, doctors))]
    while pending:
        doc = min(range(len(free_at)), key=free_at.__getitem__)
        moment = max(free_at[doc], pending[0].arrival)
        if lunch_from <= moment < lunch_to:  # doctor takes the lunch break, then resumes
            free_at[doc] = lunch_to + timedelta(minutes=rng.uniform(0, 8))
            continue  # calls must stay in time order: pick the earliest-free doctor again
        present = [v for v in pending if v.arrival <= moment]
        nxt = next((v for v in present if v.priority == Priority.EMERGENCY), present[0])
        call = moment  # same instant the sim saw: call-next picks exactly this patient
        start = call + timedelta(minutes=rng.uniform(1, 4))
        complete = start + timedelta(minutes=max(4.0, rng.gauss(avg_minutes, avg_minutes * 0.3)))
        for when, action in ((call, "call"), (start, "start"), (complete, "complete")):
            if cutoff is None or when <= cutoff:
                nxt.events.append((when, action))
        free_at[doc] = complete + timedelta(minutes=rng.uniform(0.5, 2))
        pending.remove(nxt)


def _day_visits(rng: random.Random, start: datetime, end: datetime, scale: float,
                burst: bool) -> list[_Visit]:
    visits: list[_Visit] = []
    for dept in DEPARTMENTS:
        count = round(DAILY_VOLUME[dept.name] * scale * rng.uniform(0.85, 1.15))
        arrivals = _arrival_times(rng, count, start, end)
        if burst:
            window = min(50.0, (end - start).total_seconds() / 60)
            arrivals += sorted(end - timedelta(minutes=rng.uniform(min(2.0, window), window))
                               for _ in range(TODAY_BURST[dept.name]))
        for arrival in arrivals:
            name, age, gender = _person(rng, dept.name)
            visits.append(_Visit(
                department=dept.name, arrival=arrival.replace(microsecond=0),
                priority=Priority.EMERGENCY if rng.random() < 0.05 else Priority.NORMAL,
                name=name, age=age, gender=gender, place=rng.choice(PLACES),
                payment=rng.choices((*PaymentMethod.COUNTER, None), (40, 42, 14, 4))[0],
            ))
    return visits


def _payment(method: str | None) -> CounterPayment | None:
    if method is None:
        return None
    reference = f"UTR {secrets.randbelow(10**12):012d}" if method == PaymentMethod.UPI else None
    return CounterPayment(method=method, reference=reference)


def _today_window(now: datetime) -> tuple[datetime, datetime]:
    """Today's simulated window ends now: from opening time, or the last few hours off-peak."""
    opening = datetime.combine(now.date(), OPEN)
    start = opening if now - opening >= timedelta(hours=2) else now - timedelta(hours=3)
    midnight = datetime.combine(now.date(), Time(0, 0))
    return max(start, now - timedelta(hours=11), midnight), now


def _add_doctors(conn: sqlite3.Connection, first_day: datetime) -> dict[str, list[str]]:
    with clock_at(first_day), _acting_as("Demo Administrator"):
        for name, department, qualification in EXTRA_DOCTORS:
            doctor_service.create_doctor(conn, DoctorCreate(name=name, department=department,
                                                            qualification=qualification))
    roster: dict[str, list[str]] = {}
    for doctor in doctor_service.list_doctors(conn):
        roster.setdefault(doctor["department"], []).append(doctor["name"])
    return roster


def _replay(conn: sqlite3.Connection, predictor: WaitTimePredictor, visits: list[_Visit],
            roster: dict[str, list[str]], rng: random.Random) -> int:
    """Run every registration and status change through the services in time order."""
    # Seconds precision, and at equal times registrations go first: a patient who arrived in the
    # same second as a call was already in the queue in the simulation too.
    timeline: list[tuple[datetime, int, int, str]] = []
    for index, visit in enumerate(visits):
        timeline.append((visit.arrival, 0, index, "register"))
        timeline += [(when.replace(microsecond=0), order, index, action)
                     for order, (when, action) in enumerate(visit.events, 1)]
    timeline.sort()

    tokens: dict[int, str] = {}
    for moment, _, index, action in timeline:
        visit = visits[index]
        if action == "register":
            actor = rng.choice(RECEPTIONISTS)
        else:
            actor = rng.choice(roster.get(visit.department) or [None])
        with clock_at(moment), _acting_as(actor):
            if action == "register":
                patient = patient_service.register(conn, predictor, PatientCreate(
                    name=visit.name, age=visit.age, gender=visit.gender,
                    mobile=f"{rng.choice('987')}{rng.randrange(10**9):09d}", place=visit.place,
                    department=visit.department, priority=visit.priority,
                    payment=_payment(visit.payment),
                ))
                tokens[index] = patient["token"]
            elif action == "call":
                queue_service.call_next(conn, visit.department)
            elif action == "start":
                patient_service.start_consultation(conn, tokens[index])
            else:
                patient_service.complete_consultation(conn, tokens[index])
    return len(visits)


def _book_appointments(conn: sqlite3.Connection, rng: random.Random, now: datetime) -> int:
    """About a fortnight of bookings: past visits completed or cancelled, upcoming ones open."""
    booked = 0
    taken: set[tuple[str, str, str]] = set()
    for offset in range(-HISTORY_DAYS, 7):
        day = now.date() + timedelta(days=offset)
        for _ in range(rng.randint(4, 7) if offset >= 0 else rng.randint(3, 5)):
            dept = rng.choice(DEPARTMENTS).name
            slot = rng.choice(SLOTS)
            if (dept, day.isoformat(), slot) in taken:
                continue
            taken.add((dept, day.isoformat(), slot))
            visit_at = datetime.combine(day, Time.fromisoformat(slot))
            booked_at = min(visit_at - timedelta(days=rng.randint(1, 4), hours=rng.randint(0, 6)),
                            now - timedelta(minutes=5))
            if visit_at <= booked_at:
                continue
            pay_now = rng.random() < 0.55
            name, _, _ = _person(rng, dept)
            with clock_at(booked_at), _acting_as(rng.choice(RECEPTIONISTS)):
                appointment = appointment_service.create_appointment(conn, AppointmentCreate(
                    patient_name=name, mobile=f"{rng.choice('987')}{rng.randrange(10**9):09d}",
                    department=dept, date=day, time=slot,
                    reason=rng.choice(APPOINTMENT_REASONS[dept]),
                    payment=_payment(rng.choice(PaymentMethod.COUNTER)) if pay_now else None,
                ))
            booked += 1
            if visit_at > now:
                continue  # upcoming: stays Scheduled / Confirmed
            outcome = rng.choices(("Completed", "Cancelled", None), (78, 14, 8))[0]
            with clock_at(visit_at), _acting_as(rng.choice(RECEPTIONISTS)):
                if outcome == "Completed" and not pay_now:
                    appointment_service.confirm_payment(conn, appointment["id"], _payment(PaymentMethod.CASH))
                if outcome:
                    appointment_service.update_status(conn, appointment["id"], outcome)
    return booked


def _add_staff(conn: sqlite3.Connection, now: datetime) -> int:
    hidden_password = hash_password(secrets.token_urlsafe(16))  # demo-only accounts, nobody signs in
    for username, full_name, role, department, status, last_login in EXTRA_STAFF:
        if conn.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            continue
        created = now - timedelta(days=HISTORY_DAYS + 3 if status != UserStatus.PENDING else 0, hours=2)
        with clock_at(created), transaction(conn):
            user_id = user_service.insert_user(
                conn, username=username, full_name=full_name, password_hash=hidden_password,
                role=role, department=department, status=status, must_change_password=False,
            )
            if last_login is not None:
                conn.execute("UPDATE users SET last_login_at = ? WHERE id = ?", (
                    (now - timedelta(days=last_login, hours=1)).isoformat(timespec="seconds"), user_id,
                ))
    return len(EXTRA_STAFF)


def seed_demo(conn: sqlite3.Connection, predictor: WaitTimePredictor,
              now: datetime | None = None) -> dict[str, int]:
    """Build the whole demo, ending at ``now`` (default: the real time). Returns counts."""
    rng = random.Random(20261203)
    predictor = _MemoPredictor(predictor) if predictor.loaded else predictor
    now = (now or datetime.now()).replace(microsecond=0)
    first_day = datetime.combine(now.date() - timedelta(days=HISTORY_DAYS), Time(8, 0))
    roster = _add_doctors(conn, first_day)
    doctors_per_dept = {d: len(names) for d, names in roster.items()}

    patients = 0
    for offset in range(HISTORY_DAYS, -1, -1):
        day = now.date() - timedelta(days=offset)
        today = offset == 0
        if today:
            start, end = _today_window(now)
            off_duty = next(d for d in doctor_service.list_doctors(conn) if d["name"] == OFF_DUTY_TODAY)
            with clock_at(start), _acting_as("Demo Receptionist"):
                doctor_service.set_availability(conn, off_duty["id"], False)
        else:
            start, end = datetime.combine(day, OPEN), datetime.combine(day, CLOSE)
        scale = (end - start) / (datetime.combine(day, CLOSE) - datetime.combine(day, OPEN))
        visits = _day_visits(rng, start, end, min(1.0, scale) * (1.1 if today else 1.0), today)
        # A normal day: doctors from 09:15. Seeded out of hours, today's window is the last few
        # hours instead, and the session there starts 20 min into it, so the demo is always live.
        opd_start = datetime.combine(day, OPD_START)
        if today and start != datetime.combine(day, OPEN):
            opd_start = start + timedelta(minutes=20)
        by_dept: dict[str, list[_Visit]] = {}
        for visit in visits:
            by_dept.setdefault(visit.department, []).append(visit)
        for dept in DEPARTMENTS:
            doctors = doctors_per_dept.get(dept.name, 1) - (1 if today and dept.name == "Cardiology" else 0)
            _simulate(by_dept.get(dept.name, []), doctors, dept.avg_service_time, rng,
                      opd_start, cutoff=end if today else None)
        patients += _replay(conn, predictor, visits, roster, rng)

    return {
        "patients": patients,
        "appointments": _book_appointments(conn, rng, now),
        "staff": _add_staff(conn, now),
        "doctors": sum(doctors_per_dept.values()),
    }
