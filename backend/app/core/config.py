"""Environment-driven settings (prefix ``MEDIFLOW_``).

Settings marked "auto" in the contract are ``None`` by default and resolved by a property from
``env``: production turns on secure cookies, hides the API docs and empties the CORS list.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]

DEV_CORS_ORIGINS = (
    "http://127.0.0.1:8000", "http://localhost:8000",
    "http://127.0.0.1:5500", "http://localhost:5500",
)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MEDIFLOW_", protected_namespaces=())

    env: Literal["development", "production"] = "development"
    hospital_name: str = "MediFlow Hospital"
    db_path: Path = REPO_ROOT / "backend" / "data" / "hospital.db"
    model_path: Path = REPO_ROOT / "ml" / "models" / "waiting_time_model.pkl"
    model_meta_path: Path = REPO_ROOT / "ml" / "models" / "model_meta.json"
    frontend_dir: Path = REPO_ROOT / "frontend"

    admin_username: str = "admin"
    admin_password: str = ""
    allow_signup: bool = True
    demo_mode: bool = False
    session_hours: int = Field(default=12, ge=1, le=24 * 30)

    cookie_secure: bool | None = None  # auto
    cors_origins: str | None = None  # auto; comma-separated
    docs_enabled: bool | None = None  # auto

    upi_id: str = ""
    upi_payee: str = ""  # empty → the hospital name
    razorpay_key_id: str = ""
    razorpay_key_secret: str = ""

    log_level: Literal["debug", "info", "warning", "error"] = "info"

    @field_validator("env", "log_level", mode="before")
    @classmethod
    def _lowercase(cls, value: object) -> object:
        return value.strip().lower() if isinstance(value, str) else value

    @property
    def is_production(self) -> bool:
        return self.env == "production"

    @property
    def secure_cookies(self) -> bool:
        """``Secure`` flag on the session cookie (and HSTS): on in production unless overridden."""
        return self.is_production if self.cookie_secure is None else self.cookie_secure

    @property
    def api_docs_enabled(self) -> bool:
        """Serve /api/docs + /api/openapi.json: on in development unless overridden."""
        return not self.is_production if self.docs_enabled is None else self.docs_enabled

    @property
    def cors_origin_list(self) -> list[str]:
        """Explicit origins allowed to call the API with credentials. ``null`` is never allowed."""
        if self.cors_origins is None:
            origins: tuple[str, ...] | list[str] = () if self.is_production else DEV_CORS_ORIGINS
        else:
            origins = [origin.strip() for origin in self.cors_origins.split(",")]
        return [origin for origin in origins if origin and origin.lower() != "null"]

    @property
    def online_payments_enabled(self) -> bool:
        return bool(self.razorpay_key_id and self.razorpay_key_secret)


@lru_cache
def get_settings() -> Settings:
    return Settings()
