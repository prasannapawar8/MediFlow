"""Who may call what — the single permission table for every ``/api`` route.

Keys are ``(HTTP method, route path template)`` exactly as FastAPI registers them, e.g.
``("POST", "/api/patients/{token}/start")``. ``app.api.security.authorize`` enforces this table for
every API router, and ``tests/test_security.py`` fails if a route is neither public nor listed.
A route missing from both is denied (403) — new endpoints must be added here.
"""

from __future__ import annotations

from typing import Final

from app.core.constants import Role

Route = tuple[str, str]

API_PREFIX: Final = "/api"

EVERYONE: Final = frozenset(Role.ALL)
DESK: Final = frozenset({Role.ADMIN, Role.RECEPTION})
ADMIN: Final = frozenset({Role.ADMIN})

# No session needed.
PUBLIC_ROUTES: Final[frozenset[Route]] = frozenset({
    ("GET", "/api/health"),
    ("GET", "/api/config"),
    ("GET", "/api/display"),
    ("GET", "/api/setup/status"),
    ("POST", "/api/setup"),
    ("POST", "/api/auth/login"),
    ("POST", "/api/auth/signup"),
    ("POST", "/api/auth/logout"),
})

# Signed-in routes and the roles allowed to use them.
ROUTE_ROLES: Final[dict[Route, frozenset[str]]] = {
    # Own account
    ("GET", "/api/auth/me"): EVERYONE,
    ("POST", "/api/auth/change-password"): EVERYONE,
    # Read-only views
    ("GET", "/api/departments"): EVERYONE,
    ("GET", "/api/stats"): EVERYONE,
    ("GET", "/api/activity"): EVERYONE,
    ("GET", "/api/model/info"): EVERYONE,
    ("GET", "/api/patients"): EVERYONE,
    ("GET", "/api/patients/{token}"): EVERYONE,
    ("GET", "/api/queue/{department}"): EVERYONE,
    ("GET", "/api/doctors"): EVERYONE,
    ("GET", "/api/appointments"): EVERYONE,
    # Patients and queue
    ("POST", "/api/patients/register"): DESK,
    ("POST", "/api/patients/{token}/confirm-payment"): DESK,
    ("POST", "/api/patients/{token}/start"): EVERYONE,
    ("POST", "/api/patients/{token}/complete"): EVERYONE,
    ("POST", "/api/queue/{department}/call-next"): EVERYONE,
    # Doctors
    ("POST", "/api/doctors"): ADMIN,
    ("PUT", "/api/doctors/{doctor_id}/availability"): DESK,
    # Appointments
    ("POST", "/api/appointments"): DESK,
    ("POST", "/api/appointments/{appointment_id}/confirm-payment"): DESK,
    ("PUT", "/api/appointments/{appointment_id}/status"): EVERYONE,
    # Payments and prediction
    ("POST", "/api/payments/order"): DESK,
    ("POST", "/api/predict-waiting-time"): EVERYONE,
    # Administration
    ("GET", "/api/users"): ADMIN,
    ("POST", "/api/users"): ADMIN,
    ("PATCH", "/api/users/{user_id}"): ADMIN,
    ("GET", "/api/admin/backup"): ADMIN,
    ("PUT", "/api/admin/settings"): ADMIN,
}


def is_public(route: Route) -> bool:
    return route in PUBLIC_ROUTES


def allowed_roles(route: Route) -> frozenset[str]:
    """Roles allowed on ``route``; empty (deny) for routes missing from the table."""
    return ROUTE_ROLES.get(route, frozenset())
