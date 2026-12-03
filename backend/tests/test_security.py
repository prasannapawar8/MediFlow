from __future__ import annotations

import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi import APIRouter, Depends, FastAPI
from fastapi.testclient import TestClient

from app.api.security import authorize
from app.core import permissions
from app.core.config import Settings
from app.core.constants import Role
from app.main import create_app
from tests.conftest import TEST_PASSWORD, RegisterFn, add_user, patient_payload, sign_in

CSRF = {"X-Requested-With": "MediFlow"}


def api_routes(app: FastAPI) -> set[tuple[str, str]]:
    """Every (method, path template) the app serves under /api, from its OpenAPI description."""
    return {
        (method.upper(), path)
        for path, operations in app.openapi()["paths"].items()
        for method in operations
        if path.startswith("/api/")
    }


def concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "1", path)


# ---- the permission table -------------------------------------------------------------------------

def test_every_api_route_is_public_or_in_the_permission_table(app: FastAPI) -> None:
    routes = api_routes(app)
    assert len(routes) > 30
    missing = sorted(r for r in routes if not permissions.is_public(r)
                     and r not in permissions.ROUTE_ROLES)
    assert missing == [], f"add these routes to app/core/permissions.py: {missing}"
    assert not permissions.PUBLIC_ROUTES & permissions.ROUTE_ROLES.keys()
    for roles in permissions.ROUTE_ROLES.values():
        assert roles and roles <= set(Role.ALL)


def test_every_protected_route_rejects_anonymous_requests(app: FastAPI,
                                                          anon_client: TestClient) -> None:
    """Proves the single authorize dependency is applied to every router."""
    for method, path in sorted(api_routes(app)):
        if permissions.is_public((method, path)):
            continue
        response = anon_client.request(method, concrete(path))
        assert response.status_code == 401, (method, path, response.text)
        assert response.json()["detail"] == "Not signed in"


def test_route_missing_from_table_is_denied(app: FastAPI, settings: Settings) -> None:
    extra = APIRouter()

    @extra.get("/forgotten")
    def forgotten() -> dict:
        return {}

    app.include_router(extra, prefix="/api", dependencies=[Depends(authorize)])
    with TestClient(app) as c:
        sign_in(c, settings.db_path, Role.ADMIN)
        response = c.get("/api/forgotten")
        assert response.status_code == 403
        assert response.json()["detail"] == "Your role (admin) cannot do this"


def test_public_routes_need_no_session(anon_client: TestClient) -> None:
    for path in ("/api/health", "/api/config", "/api/display", "/api/setup/status"):
        assert anon_client.get(path).status_code == 200, path
    display = anon_client.get("/api/display").json()
    assert display["hospital_name"] == "MediFlow Hospital"


def test_display_shows_tokens_only(anon_client: TestClient, register: RegisterFn) -> None:
    register()
    body = anon_client.get("/api/display").text
    assert "T001" in body
    assert "Riya" not in body


# ---- role matrix (samples from the contract table) -------------------------------------------------

def test_doctor_permissions(doctor_client: TestClient, register: RegisterFn) -> None:
    denied = doctor_client.post("/api/patients/register", json=patient_payload())
    assert denied.status_code == 403
    assert denied.json()["detail"] == "Your role (doctor) cannot do this"
    assert doctor_client.post("/api/doctors", json={
        "name": "Dr. New", "department": "ENT", "qualification": "MBBS"}).status_code == 403
    assert doctor_client.put("/api/doctors/1/availability",
                             json={"available": False}).status_code == 403
    assert doctor_client.get("/api/admin/backup").status_code == 403
    assert doctor_client.post("/api/payments/order", json={
        "purpose": "registration", "department": "Cardiology"}).status_code == 403

    patient = register()
    called = doctor_client.post("/api/queue/Cardiology/call-next")
    assert called.status_code == 200
    assert doctor_client.post(f"/api/patients/{patient['token']}/start").status_code == 200
    assert doctor_client.post(f"/api/patients/{patient['token']}/complete").status_code == 200
    assert doctor_client.post("/api/predict-waiting-time", json={
        "queue_size": 3, "avg_service_time": 10, "hour_of_day": 11,
        "doctors_available": 1}).status_code == 200
    for path in ("/api/stats", "/api/departments", "/api/activity", "/api/patients",
                 "/api/queue/Cardiology", "/api/doctors", "/api/appointments", "/api/model/info"):
        assert doctor_client.get(path).status_code == 200, path


def test_reception_permissions(reception_client: TestClient) -> None:
    assert reception_client.post("/api/patients/register", json=patient_payload()).status_code == 201
    assert reception_client.put("/api/doctors/1/availability",
                                json={"available": False}).status_code == 200
    denied = reception_client.post("/api/doctors", json={
        "name": "Dr. New", "department": "ENT", "qualification": "MBBS"})
    assert denied.status_code == 403
    assert denied.json()["detail"] == "Your role (reception) cannot do this"
    assert reception_client.put("/api/admin/settings",
                                json={"hospital_name": "Mine"}).status_code == 403
    assert reception_client.get("/api/users").status_code == 403


def test_actor_is_recorded(reception_client: TestClient, client: TestClient) -> None:
    reception_client.post("/api/patients/register", json=patient_payload())
    client.put("/api/doctors/1/availability", json={"available": False})
    entries = client.get("/api/activity").json()
    assert [(e["type"], e["actor"]) for e in entries[:2]] == [
        ("doctor_availability", "Test Admin"),
        ("patient_registered", "Asha Patil"),
    ]


# ---- CSRF ---------------------------------------------------------------------------------------

def test_unsafe_methods_need_the_csrf_header(app: FastAPI, settings: Settings) -> None:
    with TestClient(app) as c:
        sign_in(c, settings.db_path, Role.ADMIN)
        del c.headers["X-Requested-With"]
        assert c.get("/api/auth/me").status_code == 200  # safe methods are exempt
        for method, path in (("POST", "/api/auth/logout"), ("POST", "/api/patients/register"),
                             ("PUT", "/api/doctors/1/availability"), ("PATCH", "/api/users/1"),
                             ("POST", "/api/setup")):
            response = c.request(method, path, json={})
            assert response.status_code == 403, path
            assert response.json()["detail"] == "Missing X-Requested-With header"
        wrong = c.post("/api/auth/logout", headers={"X-Requested-With": "XMLHttpRequest"})
        assert wrong.status_code == 403
        assert c.get("/api/auth/me").status_code == 200  # the logout above never ran


# ---- headers, cookies, docs, CORS -----------------------------------------------------------------

def test_security_headers_on_api_responses(client: TestClient) -> None:
    headers = client.get("/api/health").headers
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["x-frame-options"] == "DENY"
    assert headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert headers["permissions-policy"] == "camera=(), microphone=(), geolocation=()"
    assert "content-security-policy" not in headers  # JSON, not HTML
    assert "strict-transport-security" not in headers  # development: no secure cookies
    assert client.get("/api/nope").headers["x-frame-options"] == "DENY"  # errors too


def test_csp_on_html(settings: Settings, tmp_path: Path) -> None:
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<!DOCTYPE html><title>MediFlow</title>", encoding="utf-8")
    with TestClient(create_app(settings.model_copy(update={"frontend_dir": frontend}))) as c:
        csp = c.get("/").headers["content-security-policy"]
        assert csp.startswith("default-src 'self'; script-src 'self' https://checkout.razorpay.com;")
        assert "frame-ancestors 'none'" in csp
        assert "object-src 'none'" in csp


@pytest.fixture
def production(settings: Settings) -> Iterator[TestClient]:
    prod = settings.model_copy(update={"env": "production"})
    with TestClient(create_app(prod), base_url="https://testserver", headers=CSRF) as c:
        yield c


def test_production_cookie_flags_and_hsts(production: TestClient, settings: Settings) -> None:
    add_user(settings.db_path, "asha", Role.RECEPTION)
    response = production.post("/api/auth/login",
                               json={"username": "asha", "password": TEST_PASSWORD})
    assert response.status_code == 200
    cookie = response.headers["set-cookie"]
    for flag in ("HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=43200"):
        assert flag in cookie
    assert response.headers["strict-transport-security"].startswith("max-age=")
    assert production.get("/api/auth/me").status_code == 200
    assert production.get("/api/config").json()["environment"] == "production"


def test_docs_disabled_in_production(production: TestClient) -> None:
    for path in ("/api/docs", "/api/openapi.json", "/docs", "/redoc", "/openapi.json"):
        assert production.get(path).status_code == 404, path


def test_docs_in_development(client: TestClient) -> None:
    docs = client.get("/api/docs")
    assert docs.status_code == 200
    assert "content-security-policy" not in docs.headers  # Swagger UI needs its CDN assets
    assert client.get("/api/openapi.json").json()["info"]["version"] == "4.0.0"
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404, path


def test_cors_with_credentials(client: TestClient) -> None:
    preflight = client.options("/api/patients/register", headers={
        "Origin": "http://localhost:5500",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-requested-with",
    })
    assert preflight.status_code == 200
    assert preflight.headers["access-control-allow-origin"] == "http://localhost:5500"
    assert preflight.headers["access-control-allow-credentials"] == "true"
    assert client.get("/api/health", headers={"Origin": "null"}).headers.get(
        "access-control-allow-origin") is None


def test_production_has_no_cors_origins(production: TestClient) -> None:
    response = production.get("/api/health", headers={"Origin": "http://localhost:5500"})
    assert "access-control-allow-origin" not in response.headers


def test_settings_auto_values() -> None:
    dev = Settings(env="development")
    assert (dev.secure_cookies, dev.api_docs_enabled) == (False, True)
    assert "http://localhost:8000" in dev.cors_origin_list
    assert "null" not in dev.cors_origin_list

    prod = Settings(env="Production")
    assert (prod.secure_cookies, prod.api_docs_enabled, prod.cors_origin_list) == (True, False, [])

    custom = Settings(env="production", cookie_secure=False, docs_enabled=True,
                      cors_origins="https://desk.example.org, null ,")
    assert (custom.secure_cookies, custom.api_docs_enabled) == (False, True)
    assert custom.cors_origin_list == ["https://desk.example.org"]
    with pytest.raises(ValueError):
        Settings(env="staging")
